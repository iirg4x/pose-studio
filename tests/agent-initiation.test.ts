import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeProject } from '../shared/project-codec.mjs';
import { validateLibrary } from '../src/core/library';
import { sample } from '../src/core/model';
import { loadAgentRig, runJob } from '../src/agent/headless';
import { keyControl } from '../src/agent/keys';
import type { PoseSampler } from '../src/agent/poseSampler';
import type { validateMotion } from '../src/agent/validation';
import { inspectGait } from '../src/agent/inspectGait';
import { planWalk } from '../src/agent/planWalk';

const rhythm = {
  seed: 41,
  transfer: 1,
  stanceFit: 1,
  footRoll: 1,
  trunkFollow: 1,
  wristTravelM: 0.37,
};
const fit = { ...rhythm, footPlacement: 1, startFromRest: 1 };
const style = { steps: 5, distance: 2.6, rhythm: fit };
const physical = (result: unknown) => (result as ReturnType<typeof validateMotion>).physics!;
const gait = (result: unknown) => result as ReturnType<typeof inspectGait>;

describe('planning a start from double support', () => {
  it('preserves explicit marks, wait, clearance and width while fitting default shoe spacing', () => {
    const base = planWalk({ ...style, rhythm }, 30, 106, 0);
    const zero = planWalk(
      { ...style, rhythm: { ...rhythm, footPlacement: 0, startFromRest: 0 } },
      30,
      106,
      0,
    );
    expect(zero.steps).toEqual(base.steps);
    const plan = planWalk(style, 30, 106, 0);
    expect(plan.steps.map((q) => q.land)).toEqual(base.steps.map((q) => q.land));
    expect(plan.steps[0].lift).toBe(base.steps[0].lift);
    expect(plan.steps[1].lift).toBeGreaterThan(base.steps[1].lift);
    expect(Math.abs(plan.steps[1].to[0])).toBeLessThan(Math.abs(base.steps[1].to[0]));
    expect(plan.steps[0].clearance).toBeLessThan(base.steps[0].clearance!);
    const explicit = {
      ...style,
      clearance: 0.036,
      stanceWidth: 0.194,
      lead: 'r' as const,
      rest: { beforeSeconds: 0.8 },
    };
    const options = planWalk(explicit, 30, 130, 0);
    expect(options.rest).toMatchObject({ beforeFrames: 24, startOn: 'l' });
    expect(options.steps[0]).toMatchObject({ side: 'r', lift: plan.steps[0].lift + 24 });
    const other = planWalk({ ...explicit, rhythm }, 30, 130, 0);
    expect(options.steps.map((q) => q.to)).toEqual(other.steps.map((q) => q.to));
    expect(options.steps.map((q) => q.clearance)).toEqual(other.steps.map((q) => q.clearance));
  });
  it('rejects invalid blends and incompatible requests before generating keys', () => {
    for (const key of ['footPlacement', 'startFromRest'])
      for (const value of [-0.01, Infinity, NaN, 1.01]) {
        expect(() => planWalk({ ...style, rhythm: { ...fit, [key]: value } }, 30, 106, 0)).toThrow(
          key,
        );
      }
    expect(() => planWalk({ ...style, steps: 4, cycle: true }, 30, 64, 0)).toThrow(/startFromRest/);
    expect(() => planWalk({ ...style, carry: { side: 'l', massKg: 5 } }, 30, 106, 0)).toThrow(
      /startFromRest/,
    );
    expect(() => planWalk({ ...style, stepOver: { heightM: 0.08 } }, 30, 106, 0)).toThrow(
      /startFromRest/,
    );
    expect(() => planWalk({ ...style, turn: { yawDeg: 28 } }, 30, 106, 0)).toThrow(/startFromRest/);
  });
});

describe('solved motion from standing', () => {
  let sampler: PoseSampler;
  beforeAll(async () => {
    sampler = await loadAgentRig(Uint8Array.from(await readFile('public/assets/manny.glb')).buffer);
  });
  it('keeps the right leg soft through the first heel strike and locates a premature extension after editing', async () => {
    const job = JSON.parse(await readFile('docs/agent/character-walk.json', 'utf8'));
    const { report, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(report).toMatchObject({ ok: true, checked: 'clip' });
    const g = gait(report.results[3]);
    const start = g.start!;
    expect(start).toMatchObject({
      side: 'r',
      lift: 28,
      land: 40,
      otherLift: 45,
      otherLand: 57,
      extension: { joint: 'calf_r', side: 'r' },
      review: [],
    });
    expect(start.extension.kneeDeg).toBeGreaterThan(11);
    expect(start.extension.spareReachMm).toBeGreaterThan(4);
    expect(start.extension.atLandingDeg).toBeCloseTo(g.steps[0].strikeKneeDeg, 5);
    expect(start.kneeReboundDeg.value).toBeLessThan(1.5);
    expect(g.steps[0].landing!.knee.mps2).toBeLessThan(11);
    expect(physical(report.results[4]).coverage.complete).toBe(true);

    const clip = validateLibrary(await decodeProject(output!)).clips[0];
    const reopened = inspectGait(sampler, clip).start!;
    expect(reopened.extension).toEqual(start.extension);
    const frame = start.land - 0.75;
    const foot = sample(clip.project.tracks.foot_r, frame);
    foot.p[2] += 0.014;
    keyControl(clip.project, 'foot_r', frame, { p: foot.p });
    const edited = inspectGait(sampler, clip).start!;
    expect(edited.review).toContainEqual({
      cue: 'earlyRebend',
      metric: 'kneeReboundDeg',
      joint: 'calf_r',
      side: 'r',
      frame,
      measured: edited.kneeReboundDeg.value,
      reference: 2.2,
      direction: 'above',
      unit: 'deg',
    });
    expect(edited.extension.spareReachMm).toBeLessThan(start.extension.spareReachMm);
  }, 90000);
  it('softens the pickup and coordinates the rear heel and arms without losing the final press', async () => {
    const job = JSON.parse(await readFile('docs/agent/start.json', 'utf8'));
    const { report: r, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(r).toMatchObject({ ok: true, checked: 'clip' });
    const plan = r.results[1] as ReturnType<typeof planWalk>;
    expect(r.results[2]).toMatchObject({ steps: plan.steps, drive: { rhythm: fit } });
    expect(r.results[3]).toMatchObject({
      op: 'glance',
      from: 88,
      arrive: 109,
      leave: 148,
      to: 175,
      peak: { turnDeg: expect.any(Number) },
    });
    expect(r.results[4]).toMatchObject({
      op: 'press',
      side: 'r',
      arrive: 130,
      leave: 144,
      forceN: 12,
    });
    const g = gait(r.results[5]),
      p = physical(r.results[6]);
    const start = g.start!;
    expect(start).toMatchObject({
      side: 'l',
      support: 'r',
      from: 0,
      lift: 13,
      land: 25,
      otherLift: 30,
      otherLand: 42,
      comparable: true,
      review: [],
    });
    expect(start.shiftMm.value).toBeGreaterThan(45);
    expect(start.extension).toMatchObject({ joint: 'calf_l', side: 'l' });
    expect(start.kneeReboundDeg.value).toBeLessThan(1.5);
    expect(start.dropMm.value).toBeGreaterThan(20);
    expect(start.lowPointMs.value).toBeGreaterThan(25);
    expect(start.lowPointMs.value).toBeLessThan(125);
    expect(start.lowPointMs.frame).toBeGreaterThan(start.land);
    expect(start.acceptance.verticalSpeedMps).toBeLessThan(0);
    expect(start.acceptance.pelvis.leadForwardDeg).toBeGreaterThan(1);
    expect(start.acceptance.pelvis.leadForwardDeg).toBeLessThan(5.5);
    expect(start.acceptance.shoulders.leadForwardDeg).toBeLessThan(-1);
    expect(start.acceptance.elbowBendDeg.l.atLift).toBeGreaterThan(20);
    expect(start.heelAtLiftMm.value).toBeGreaterThan(30);
    expect(start.pickupMps2.value).toBeLessThan(12);
    expect(start.brakingMps2.frame).toBeGreaterThan((start.land + start.lift) / 2);
    expect(start.brakingMps2.frame).toBeLessThanOrEqual(start.land);
    expect(start.brakingMps2.value).toBeGreaterThan(-18);
    expect(start.brakingMps2.value).toBeLessThan(-8);
    expect(start.wristAtLandingMm.l).toBeLessThan(0);
    expect(start.wristAtLandingMm.r).toBeGreaterThan(0);
    expect(g.footPlacement.measured).toBe(g.samples);
    expect(g.footPlacement.closest!.mm).toBeGreaterThan(20);
    expect(g.footPlacement.overlaps).toEqual([]);
    expect(g.footPlacement.landings).toHaveLength(5);
    expect(g.steps[2].release).toMatchObject({ sampleHz: 120 });
    expect(g.steps[2].release!.knee.mps2).toBeLessThan(60);
    expect(p.footprint).toBe('Manny contour');
    expect(p.compressiveSamples).toBeGreaterThan(10);
    expect(p.coverage.complete).toBe(true);
    expect(p.distributionCounts).toEqual({ solved: 783, infeasible: 0, unresolved: 0 });
    expect(p.presses).toHaveLength(1);
    const reopen = await runJob(
      sampler,
      { operations: [{ op: 'gait' }, { op: 'audit' }] },
      output,
      r.clipId,
    );
    expect(reopen.report.ok).toBe(true);
    expect(gait(reopen.report.results[0]).start).toEqual(start);
    expect(gait(reopen.report.results[0]).footPlacement).toEqual(g.footPlacement);
    expect(physical(reopen.report.results[1]).distributionCounts).toEqual(p.distributionCounts);

    const old = await runJob(sampler, {
      create: job.create,
      operations: [
        job.operations[0],
        { ...job.operations[2], rhythm },
        { op: 'gait' },
        { op: 'audit' },
      ],
    });
    expect(old.report.ok).toBe(true);
    const original = gait(old.report.results[2]).start!;
    expect(original.review.map((q) => q.cue)).toEqual(
      expect.arrayContaining([
        'littleTransfer',
        'littleSettle',
        'earlyThrust',
        'unevenSupport',
        'earlyPushOff',
      ]),
    );
    expect(original.review.find((q) => q.cue === 'earlyThrust')).toMatchObject({
      frame: original.pickupMps2.frame,
      side: 'l',
      joint: 'foot_l',
      unit: 'm/s^2',
      measured: original.pickupMps2.value,
    });
    expect(start.pickupMps2.value).toBeLessThan(0.6 * original.pickupMps2.value);
    expect(start.peakKneeRateDegPerSec.value).toBeLessThan(original.peakKneeRateDegPerSec.value);
    expect(start.backPitchDeg.value).toBeLessThan(original.backPitchDeg.value);
    expect(original.land).toBe(start.land);
  }, 120000);

  it('measures the other lead after a wait and excludes a load during the first swing', async () => {
    const walk = {
      ...style,
      op: 'walk',
      drive: 'overground',
      lead: 'r',
      rest: { beforeSeconds: 0.8, staggerM: 0.12 },
    };
    const job = {
      create: { name: 'Wait', fps: 30, end: 130 },
      operations: [
        { op: 'rules', physics: { substeps: 4 } },
        walk,
        { op: 'gait' },
        { op: 'audit' },
      ],
    };
    const { report, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(report.ok).toBe(true);
    const first = gait(report.results[2]).start!;
    expect(first).toMatchObject({
      side: 'r',
      support: 'l',
      lift: 37,
      land: 49,
      from: 17,
      comparable: true,
    });
    expect(first.shiftMm.value).toBeGreaterThan(38);
    expect(first.lowPointMs.value).toBeGreaterThan(0);
    expect(first.acceptance.pelvis.leadForwardDeg).toBeGreaterThan(0);
    expect(first.acceptance.shoulders.leadForwardDeg).toBeLessThan(0);
    expect(first.acceptance.elbowBendDeg.r.atLift).toBeGreaterThan(20);
    expect(first.wristAtLandingMm.r).toBeLessThan(0);
    expect(first.wristAtLandingMm.l).toBeGreaterThan(0);
    expect(physical(report.results[3]).coverage.complete).toBe(true);
    const loaded = await runJob(
      sampler,
      {
        operations: [
          {
            op: 'rules',
            physics: { loads: [{ from: 36, to: 49, body: 'hand_r', forceN: [0, -4, 0] }] },
          },
          { op: 'gait' },
        ],
      },
      output,
      report.clipId,
    );
    expect(gait(loaded.report.results[1]).start).toMatchObject({
      comparable: false,
      referenceExcluded: 'loaded',
      pickupMps2: first.pickupMps2,
      review: [],
    });
  }, 90000);
  it.each([
    { fps: 30, end: 81, distance: 4.08, steps: 6, index: 19, substeps: 3, wristTravelM: 0.5 },
    { fps: 30, end: 57, distance: 2.88, steps: 4, index: 30, substeps: 3, wristTravelM: 0.34 },
    { fps: 30, end: 48, distance: 2.6, steps: 4, index: 31, substeps: 2, wristTravelM: 0.38 },
    { fps: 24, end: 43, distance: 2.83, steps: 4, index: 29, substeps: 2, wristTravelM: 0.276 },
    { fps: 24, end: 101, distance: 6.056, steps: 8, index: 38, substeps: 4, wristTravelM: 0.38 },
  ])(
    'keeps both feet rolling through a $fps fps seam at $end without treating it as a new start',
    async ({ fps, end, distance, steps, index, substeps, wristTravelM }) => {
      const plan = {
        cycle: true,
        lead: index % 2 ? 'l' : 'r',
        steps,
        distance,
        rhythm: {
          ...fit,
          startFromRest: 0,
          favor: index % 2 ? 'r' : 'l',
          variation: 0.7,
          seed: index * 79 + 31,
          wristTravelM,
        },
      };
      const job = {
        create: { name: 'Repeat', fps, end },
        operations: [
          { op: 'rules', physics: { substeps } },
          { op: 'planWalk', ...plan },
          { op: 'walk', drive: 'overground', ...plan },
          { op: 'gait' },
          { op: 'audit' },
        ],
      };
      const { report: r } = await runJob(sampler, job);
      expect(r.ok).toBe(true);
      const g = gait(r.results[3]),
        p = physical(r.results[4]);
      expect(r.results[2]).toMatchObject({
        steps: (r.results[1] as ReturnType<typeof planWalk>).steps,
      });
      expect(g.start).toBeUndefined();
      expect(g.steps).toHaveLength(steps);
      expect(g.steps.every((q) => q.release!.knee.mps2 < 55)).toBe(true);
      expect(g.footPlacement.overlaps).toHaveLength(0);
      expect(p.distributionCounts).toEqual({
        solved: end * substeps + 1,
        infeasible: 0,
        unresolved: 0,
      });
      expect(p.coverage.complete).toBe(true);
    },
    60000,
  );
});

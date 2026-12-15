import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { inspectGait } from '../src/agent/inspectGait';
import type { PoseSampler } from '../src/agent/poseSampler';
import type { validateMotion } from '../src/agent/validation';
import { blankProject } from '../src/core/assets';
import { clone } from '../src/core/model';
import { fitPath } from '../src/agent/gaitFit';
import { periodicSupport } from '../src/agent/periodicSupport';

let sampler: PoseSampler;
beforeAll(async () => {
  const file = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
  );
});
const job = async (name: string) =>
  JSON.parse(await readFile('docs/agent/' + name + '.json', 'utf8'));
const gait = { op: 'gait' };
const audit = { op: 'audit', trace: true };
const walk = { op: 'walk', drive: 'overground', steps: 6, distance: 3.1 };
const make = (end = 125) => ({
  project: { ...blankProject(sampler.rig.restControls), fps: 30, end },
  frame: 0,
  drafts: {},
});
type Report = { results: unknown[] };
const inspection = (r: Report) =>
  r.results.find((q) => (q as { op: string }).op === 'gait') as ReturnType<typeof inspectGait>;
const dynamics = (r: Report) => (r.results.at(-1) as ReturnType<typeof validateMotion>).physics!;

describe('overground walking on the real authoring skeleton', () => {
  it('samples all phases, transfers weight and keeps the editable motion on reopen', async () => {
    const example = await job('overground');
    const { report: r, output } = await runJob(sampler, example, undefined, undefined, true);
    expect(r.ok).toBe(true);
    expect(r.checked).toBe('clip');
    const g = inspection(r),
      q = dynamics(r);
    expect(q.distributionCounts).toEqual({ solved: 311, infeasible: 0, unresolved: 0 });
    expect(q.warnings).toEqual([]);
    expect(q.peak.driftMm).toBeLessThan(0.01);
    expect(q.peak.gapMm).toBeLessThan(0.1);
    expect(q.peak.penetrationMm).toBeLessThan(0.01);
    expect(q.peak.bodyWeights).toBeLessThan(1.65);
    expect(q.flightSamples).toEqual(0);
    expect(q.effortSamples).toBe(311);
    expect(g.samples).toBe(313);
    expect(g.findings).toEqual([]);
    expect(g.steps.map((q) => q.side).join('')).toBe('lrlrlrlr');
    expect(g.steps.filter((q) => q.through)).toHaveLength(6);
    for (const step of g.steps.slice(2, 6)) {
      expect(step.stepLengthM).toBeCloseTo(example.operations[1].distance / 6.6, 2);
      expect(step.stepsPerMinute).toBeCloseTo(112.5);
      expect(step.strikeKneeDeg).toBeLessThan(16);
      expect(step.supportKneeDeg!.value).toBeLessThan(18);
      expect(step.loadingKneeDeg!.value).toBeGreaterThan(step.supportKneeDeg!.value);
      expect(step.supportKneeDeg!.frame).toBeGreaterThan(step.loadingKneeDeg!.frame);
      expect(step.heelRiseMm.value).toBeGreaterThan(185);
      expect(step.heelRiseMm.frame).toBeGreaterThan(step.lift);
      expect(step.heelRiseMm.frame).toBeLessThan(step.land);
      expect(step.toeRollDeg.value).toBeGreaterThan(16);
      expect(step.swingKneeDeg.value).toBeGreaterThan(52);
      expect(step.swingKneeDeg.value).toBeLessThan(71);
      expect(step.oppositeWristLeadMm).toBeGreaterThan(225);
      expect(step.trunkTwistDeg * (step.side === 'l' ? 1 : -1)).toBeGreaterThan(4);
    }
    const reopen = await runJob(sampler, { operations: [gait, audit] }, output, r.clipId);
    expect(reopen.report.edited).toBe(false);
    expect(inspection(reopen.report)).toEqual(g);
    expect(dynamics(reopen.report).peak).toEqual(q.peak);
    const read = await runJob(sampler, { operations: [gait] }, output);
    expect(read.report.checked).toBeNull();
    expect(read.report.edited).toEqual(false);
    expect(inspection(read.report)).toEqual(g);
  }, 120000);

  it('measures a low recovery and a persistently bent support leg even if a clip is balanced', async () => {
    const spring = await job('stride');
    spring.operations.push(gait);
    const { report } = await runJob(sampler, spring);
    expect(report.ok).toBe(true);
    expect(report.checked).toBe('clip');
    const g = inspection(report);
    const cues = g.findings.map((q) => q.cue);
    expect(cues).toContain('bentSupport');
    expect(cues).toContain('lowRecovery');
    expect(cues).toContain('littleToeRoll');
    for (const row of g.findings) {
      expect(row.joint.endsWith('_' + row.side)).toBe(true);
      expect(row.frame).toBeGreaterThanOrEqual(0);
      expect(row.frame).toBeLessThanOrEqual(report.end);
      expect(row.unit === 'deg' || row.unit === 'mm').toBe(true);
      if (row.cue === 'bentSupport') expect(row.measured).toBeGreaterThan(row.reference);
      else expect(row.measured).toBeLessThan(row.reference);
    }
  }, 120000);

  it('plants a right-leading five-step walk across the sole-to-toe transition on a raised floor', () => {
    const input = make(110),
      copy = clone(input);
    const r = runOperations(input, sampler, [
      { op: 'rules', physics: { floorY: 0.35, massKg: 68 } },
      { ...walk, steps: 5, lead: 'r', distance: 2.36 },
      gait,
      audit,
    ]);
    expect(input).toEqual(copy);
    expect(r.ok).toBe(true);
    expect(
      inspection(r)
        .steps.map((q) => q.side)
        .join(''),
    ).toBe('rlrlr');
    expect(dynamics(r).distributionCounts).toEqual({ solved: 219, infeasible: 0, unresolved: 0 });
    expect(dynamics(r).peak.supportExcessMm).toBeLessThan(0.1);
    expect(dynamics(r).peak.gapMm).toBeLessThan(0.1);
    expect(inspection(r).steps[2].heelRiseMm.value).toBeLessThan(285);
  }, 120000);

  it('carries ground forces, stance and cadence across a translated repeat', async () => {
    const { report, output } = await runJob(
      sampler,
      await job('walk-cycle'),
      undefined,
      undefined,
      true,
    );
    expect(report.ok).toBe(true);
    const g = inspection(report);
    expect(g.findings).toEqual([]);
    expect(g.steps).toHaveLength(2);
    for (const step of g.steps) {
      expect(step.through).toBe(true);
      expect(step.stepLengthM).toBeCloseTo(0.715, 4);
      expect(step.stepsPerMinute).toBeCloseTo(112.5);
      expect(step.supportKneeDeg!.value).toBeLessThan(16);
      expect(step.loadingKneeDeg!.value).toBeGreaterThan(16);
    }
    const after = await runJob(sampler, { operations: [gait, audit] }, output);
    expect(after.report.ok).toBe(true);
    expect(inspection(after.report)).toEqual(g);
    const info = dynamics(after.report);
    expect(info.loopTravel).toEqual([0, 0, 1.43]);
    expect(info.distributionCounts).toEqual({ solved: 65, infeasible: 0, unresolved: 0 });
    const first = info.samples![0].dynamics!,
      last = info.samples!.at(-1)!.dynamics!;
    expect(last.requiredFloorN).toEqual(first.requiredFloorN);
    expect(last.velocityMps).toEqual(first.velocityMps);
    expect(last.cop![2] - first.cop![2]).toBeCloseTo(1.43, 5);
    // A real discontinuity must still fail even with wrapped dynamics.
    const broken = await runJob(
      sampler,
      {
        operations: [
          { op: 'key', frame: 32, controls: { head: { rotationDeg: [0, 12, 0] } } },
          audit,
        ],
      },
      output,
    );
    expect(broken.report.ok).toBe(false);
    expect(broken.report.results.at(-1)).toMatchObject({
      failures: expect.arrayContaining([
        expect.objectContaining({ rule: 'loopRotation', bone: 'head' }),
      ]),
    });
  }, 120000);

  it('never interprets adjacent heel, sole and toe marks as swings', () => {
    const input = make(10);
    input.project.physicalModel = {
      contacts: [
        { effector: 'foot_l', from: 0, to: 1, patch: 'heel' },
        { effector: 'foot_l', from: 2, to: 5, patch: 'sole' },
        { effector: 'foot_l', from: 6, to: 7, patch: 'toe' },
        { effector: 'foot_l', from: 10, to: 10, patch: 'heel' },
      ],
    };
    const r = runOperations(input, sampler, [gait]);
    expect(inspection(r).steps).toMatchObject([
      { lift: 7, land: 10, stepLengthM: null, stepsPerMinute: null },
    ]);
    expect(inspection(r).findings).toEqual([]);
    expect(r.edited).toBe(false);
    expect(r.project).toEqual(input.project);
  });

  it.each([
    { steps: 2 },
    { steps: 3.5 },
    { steps: [] },
    { distance: -2 },
    { distance: 1 },
    { distance: 5 },
    { lead: 'x' },
    { stanceWidth: 0.01 },
    { clearance: 0.32 },
    { stiffnessNpm: 1000 },
    { dampingNsPm: 40 },
    { cycle: 'yes' },
    { cycle: true, steps: 5 },
    { cycle: true, steps: 6 },
    { cycle: true, drive: 'timed' },
  ])('refuses incompatible options %o', (patch) => {
    const src = make(),
      prev = clone(src);
    expect(() => runOperations(src, sampler, [{ ...walk, ...patch }])).toThrow();
    expect(src).toEqual(prev);
  });
  it('requires a new take for generation and foot contacts for inspection', () => {
    const src = make();
    expect(() => runOperations(src, sampler, [gait])).toThrow(/contacts/);
    expect(() =>
      runOperations(src, sampler, [
        { op: 'key', frame: 2, controls: { hips: { p: [0, 0.01, 0] } } },
        walk,
      ]),
    ).toThrow(/fresh/);
    expect(() =>
      runOperations(src, sampler, [
        { op: 'rules', physics: { payloads: [{ body: 'hand_r', massKg: 1 }] } },
        walk,
      ]),
    ).toThrow(/unloaded/);
    expect(() => runOperations(src, sampler, [{ op: 'gait', mutate: true }])).toThrow();
  });
});

it('balances a translated periodic path including the wrap equation', () => {
  const h = [1, 0.95, 0.97, 1.03, 1.01, 1],
    force = [730, 615, 708, 822, 760, 730],
    rhs = [11, 283, 431, 731, 908, 1033];
  const z = periodicSupport(h, force, rhs, 70, 60, 1.4);
  expect(z[5] - z[0]).toBeCloseTo(1.4, 10);
  for (let i = 0; i < 5; i++) {
    const before = i ? z[i - 1] : z[4] - 1.4;
    const az = (z[i + 1] - 2 * z[i] + before) * 60 ** 2;
    expect(z[i] * force[i] - 70 * h[i] * az).toBeCloseTo(rhs[i], 6);
  }
});

it('preserves linear paths and spreads a vertical reach correction in time', () => {
  const xs = [0, 1, 2, 3, 4, 5, 6],
    limits = xs.map(() => Infinity);
  fitPath(xs, limits, 60).forEach((x, i) => expect(x).toBeCloseTo(xs[i], 8));
  limits[3] = 2.5;
  const result = fitPath(xs, limits, 60, 0.034);
  expect(result[3]).toBeLessThan(2.53);
  expect(result[2]).toBeLessThan(2);
  expect(result[4]).toBeLessThan(4);
});

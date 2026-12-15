import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { blankProject } from '../src/core/assets';
import { decodeProject } from '../shared/project-codec.mjs';
import { validateLibrary } from '../src/core/library';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { PoseSampler } from '../src/agent/poseSampler';
import { planWalk } from '../src/agent/planWalk';
import { standingLoads, type SupportSample } from '../src/agent/supportTransfers';
import type { validateMotion } from '../src/agent/validation';
import type { WalkingRest } from '../src/agent/walkRest';

let sampler: PoseSampler;
beforeAll(async () => {
  sampler = await loadAgentRig(Uint8Array.from(await readFile('public/assets/manny.glb')).buffer);
});
const dynamics = (op: unknown) => (op as ReturnType<typeof validateMotion>).physics!;
const fresh = (fps: number, end: number) => ({
  project: { ...blankProject(sampler.rig.restControls), fps, end },
  drafts: {},
  frame: 0,
});

describe('standing before and after a walk', () => {
  it('spends only the moving interval on steps, then offsets the last pair along the finish heading', () => {
    const opt = {
      distance: 5.87,
      lead: 'r' as const,
      turn: { yawDeg: -90 },
      rhythm: { seed: 129 },
    };
    const plain = planWalk(opt, 30, 181, 0.4);
    expect(plain).not.toHaveProperty('rest');
    expect(plain.operation).not.toHaveProperty('rest');
    const rest = {
      beforeSeconds: 0.65,
      afterSeconds: 1.29,
      staggerM: 0.16,
      finishOn: 'r' as const,
    };
    const plan = planWalk({ ...opt, rest }, 30, 240, 0.4);
    expect(plan.rest).toEqual({
      beforeFrames: 20,
      afterFrames: 39,
      walkFrames: 181,
      startOn: 'l',
      finishOn: 'r',
      staggerM: 0.16,
    });
    expect(plan.stepsPerMinute).toBe(plain.stepsPerMinute);
    expect(plan.steps).toHaveLength(plain.steps.length);
    expect(plan.operation.rest).toEqual(rest);
    for (const [i, s] of plan.steps.entries()) {
      expect(s.land).toBe(plain.steps[i].land + 20);
      expect(s.lift).toBe(plain.steps[i].lift + 20);
      if (i < plan.steps.length - 2) expect(s.to).toEqual(plain.steps[i].to);
    }
    const pair = plan.steps.slice(-2);
    const ahead = pair.find((q) => q.side === 'r')!,
      behind = pair.find((q) => q.side === 'l')!;
    expect(behind.to[0] - ahead.to[0]).toBeCloseTo(0.16, 7);
    expect(ahead.to[1]).toBe(0.4);
    expect(ahead.yawDeg).toBeLessThan(-90);
    expect(behind.yawDeg).toBeGreaterThan(-90);
  });

  it('rejects malformed rests, cycles, clipped holds and unsupported drives without editing', () => {
    const p = fresh(30, 160);
    const snapshot = JSON.stringify(p);
    for (const rest of [
      null,
      { beforeSeconds: 1e-9 },
      { afterSeconds: -1 },
      { beforeSeconds: 4, afterSeconds: 2 },
      { afterSeconds: NaN },
      { finishOn: 'left' },
      { staggerM: 0.26 },
      { staggerM: null },
      { wait: 1 },
    ]) {
      expect(() => planWalk({ distance: 4.5, rest: rest as WalkingRest }, 30, 160, 0)).toThrow();
    }
    expect(() => planWalk({ distance: 4.5, rest: {}, cycle: true }, 30, 160, 0)).toThrow(/cycle/);
    expect(() =>
      runOperations(p, sampler, [{ op: 'walk', distance: 4.5, steps: 8, rest: {} }]),
    ).toThrow(/overground/);
    expect(JSON.stringify(p)).toBe(snapshot);
  });

  it('skips boundary accelerations, preserves gaps and excludes flights and permanent double support', () => {
    const rows: SupportSample[] = Array.from({ length: 34 }, (_, i) => ({
      support: 'both',
      load: i === 0 || i === 33 ? null : { l: 0.67, r: 0.33, bodyWeights: 1 },
    }));
    expect(standingLoads(rows, 30, 2)).toBeUndefined();
    rows[17].support = 'none';
    expect(standingLoads(rows, 30, 2)).toBeUndefined();
    rows[17].support = 'l';
    rows[1].load = null;
    const report = standingLoads(rows, 30, 2)!;
    expect(report.start).toMatchObject({
      complete: false,
      meanFraction: null,
      missingFrames: [0.5],
    });
    expect(report.finish).toMatchObject({
      complete: true,
      meanFraction: { l: 0.67, r: 0.33 },
      missingFrames: [],
    });
    expect(report.finish!.window.to).toBe(16);
  });

  it('reopens a checked walk, arrival and glance with the same support and unchanged timing', async () => {
    const job = JSON.parse(await readFile('docs/agent/arrival.json', 'utf8'));
    const { report, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(report.ok).toBe(true);
    const plan = report.results[1] as ReturnType<typeof planWalk>;
    expect(report.results[2]).toMatchObject({ steps: plan.steps, drive: { rest: plan.rest } });
    const p = dynamics(report.results.at(-1));
    expect(p.coverage.complete).toBe(true);
    expect(p.peak.driftMm).toBeLessThan(0.05);
    expect(p.distributionCounts.solved).toBe(839);
    expect(p.standing?.start?.meanFraction?.l).toBeGreaterThan(0.57);
    expect(p.standing?.finish?.meanFraction?.l).toBeGreaterThan(0.6);
    expect(p.standing?.start?.to).toBe(plan.steps[0].lift);
    expect(p.standing?.finish?.from).toBe(plan.steps.at(-1)!.land);
    expect(p.standing?.finish?.sampleCount).toBe(19);
    const clip = validateLibrary(await decodeProject(output!)).clips[0];
    const reach = (f: number) => {
      sampler.solve(clip, f);
      return sampler.rig.position('hand_l').z - sampler.rig.position('pelvis').z;
    };
    // The first counter-swing should come forward without completing
    // a stray backwards beat while the two shoes are still on the floor.
    const arrival = [24, 28, 31, 34, 39, 42, 47].map(reach);
    for (let i = 1; i < arrival.length; i++) expect(arrival[i]).toBeGreaterThan(arrival[i - 1]);
    expect(arrival.at(-1)! - arrival[0]).toBeGreaterThan(0.15);
    const reopened = await runJob(
      sampler,
      { operations: [{ op: 'audit' }] },
      output,
      report.clipId,
    );
    expect(reopened.report.ok).toBe(true);
    expect(dynamics(reopened.report.results[0]).standing).toEqual(p.standing);
  }, 120000);

  it.each([
    ...[2, 4].map((substeps) => ({
      substeps,
      end: 152,
      steps: 7,
      distance: 3.64,
      rest: { beforeSeconds: 0.5, afterSeconds: 0.5, staggerM: 0.24, finishOn: 'r' as const },
      rhythm: {
        transfer: 1,
        stanceFit: 1,
        wristTravelM: 0.276,
        seed: 1216,
        variation: 0.7,
        favor: 'r' as const,
      },
    })),
    {
      substeps: 4,
      end: 225,
      steps: 8,
      distance: 4.81,
      rest: { beforeSeconds: 1.2, afterSeconds: 1.3, staggerM: 0.14, finishOn: 'r' as const },
      turn: { yawDeg: 87 },
      rhythm: { seed: 2243, variation: 0.88, favor: 'l' as const },
    },
  ])(
    'maintains fully resolved support through fast release and braking at $distance metres with $substeps subdivisions',
    ({ end, substeps, ...op }) => {
      const r = runOperations(fresh(30, end), sampler, [
        { op: 'rules', physics: { substeps } },
        { op: 'walk', drive: 'overground', lead: 'l', ...op },
        { op: 'audit' },
      ]);
      expect(r.ok).toBe(true);
      const p = dynamics(r.results.at(-1));
      expect(p.coverage.complete).toBe(true);
      expect(p.distributionCounts.solved).toBe(end * substeps - 1);
      expect(p.peak.driftMm).toBeLessThan(0.05);
      expect(p.peak.gapMm).toBeLessThan(0.05);
    },
    60000,
  );

  it('keeps the selected foot loaded even when the trailing shoe closes last and a case rides through a turn', () => {
    const state = fresh(30, 206);
    const op = {
      op: 'walk' as const,
      drive: 'overground' as const,
      steps: 8,
      distance: 4.5,
      lead: 'r' as const,
      rest: { beforeSeconds: 0.7, afterSeconds: 1, staggerM: 0.14, finishOn: 'r' as const },
      turn: { yawDeg: 72 },
      carry: { side: 'l' as const, massKg: 6 },
    };
    const x = runOperations(state, sampler, [op, { op: 'audit' }]);
    expect(x.ok).toBe(true);
    const p = dynamics(x.results.at(-1));
    expect(p.coverage.complete).toBe(true);
    expect(p.standing?.start?.meanFraction?.l).toBeGreaterThan(0.55);
    expect(p.standing?.finish?.meanFraction?.r).toBeGreaterThan(0.57);
    expect(p.peak.driftMm).toBeLessThan(0.05);
    expect(state.project.physicalModel).toBeUndefined();
  }, 60000);
});

import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { blankProject } from '../src/core/assets';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { PoseSampler } from '../src/agent/poseSampler';
import type { inspectGait } from '../src/agent/inspectGait';
import { planWalk } from '../src/agent/planWalk';
import { stanceTiming } from '../src/agent/stanceTiming';
import type { validateMotion } from '../src/agent/validation';

let sampler: PoseSampler;
beforeAll(async () => {
  sampler = await loadAgentRig(Uint8Array.from(await readFile('public/assets/manny.glb')).buffer);
});
const gait = (op: unknown) => (op as ReturnType<typeof inspectGait>).review.rhythm.stance;
const dynamics = (op: unknown) => (op as ReturnType<typeof validateMotion>).physics!;
const fresh = (fps: number, end: number) => ({
  project: { ...blankProject(sampler.rig.restControls), fps, end },
  drafts: {},
  frame: 0,
});
const median = (values: number[]) => {
  const a = values.slice().sort((x, y) => x - y);
  return (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2;
};

describe('stance timing', () => {
  it('locates the correct phase and reports a wrapped frame rather than a time into the next cycle', () => {
    const series = Array.from({ length: 101 }, (_, i) => ({
      frame: (i + 93) % 100,
      knee: i < 9 ? 6 + i * 2 : i < 40 ? 24 - 0.5 * (i - 9) : 8.5 + (i - 40),
      height: 48 - 0.04 * (i - 30) ** 2,
      shoulder: 5,
    }));
    const trace = { side: 'l' as const, from: 93, to: 93, series };
    const {
      observations: [first],
    } = stanceTiming([trace], false);
    expect(first.loadPeak).toMatchObject({ pct: 9, frame: 2, kneeDeg: 24 });
    expect(first.extension).toMatchObject({ pct: 40, frame: 33 });
    expect(first.crest).toMatchObject({ pct: 30, frame: 23, pelvisMm: 48 });
    expect(first.cues).toContainEqual({
      metric: 'loadPeak',
      joint: 'knee',
      frame: 2,
      measured: 9,
      unit: '%',
      direction: 'early',
    });
    const carried = stanceTiming([trace], true);
    expect(carried.reference).toBeNull();
    expect(carried.observations[0]).toEqual({ ...first, cues: [] });
    expect(stanceTiming([], false).observations).toEqual([]);
  });
  it('retains the same planned landings, lead and explicit clearance at each blend', () => {
    const request = { lead: 'r' as const, distance: 5.52, clearance: 0.039, cycle: true };
    const base = planWalk(request, 30, 129, 0);
    for (const stanceFit of [0, 0.42, 1]) {
      const plan = planWalk({ ...request, rhythm: { stanceFit } }, 30, 129, 0);
      expect(plan.steps).toEqual(base.steps);
      expect(plan.operation.clearance).toBe(request.clearance);
      expect(plan.operation.rhythm).toEqual({ stanceFit });
    }
    for (const stanceFit of [-0.1, 1.1, NaN])
      expect(() => planWalk({ ...request, rhythm: { stanceFit } }, 30, 129, 0)).toThrow(
        /stanceFit/,
      );
  });
  it('tracks absorption and shoulder travel on the saved body and compares to the same unaided footfalls', async () => {
    const job = JSON.parse(await readFile('docs/agent/stance.json', 'utf8'));
    const { report, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(report.ok).toBe(true);
    const p = dynamics(report.results.at(-1));
    expect(p.distributionCounts).toEqual({ solved: 517, infeasible: 0, unresolved: 0 });
    const measured = gait(report.results[3]),
      rows = measured.observations;
    expect(rows).toHaveLength(8);
    expect(median(rows.map((q) => q.loadPeak.pct))).toBeGreaterThanOrEqual(12);
    expect(median(rows.map((q) => q.loadPeak.pct))).toBeLessThanOrEqual(16);
    expect(rows.every((q) => q.shoulderShift.towardFootMm > 0)).toBe(true);
    for (const q of rows) {
      expect(q.laterBendDeg).toBeCloseTo(q.loaded.kneeDeg - q.accepting.kneeDeg, 4);
      expect(q.atStrike.frame).toBe(q.from);
      expect(q.cues.every((c) => c.frame >= 0 && c.frame <= 129)).toBe(true);
    }
    const reopen = await runJob(
      sampler,
      { operations: [{ op: 'gait' }, { op: 'audit' }] },
      output,
      report.clipId,
    );
    expect(gait(reopen.report.results[0])).toEqual(measured);
    expect(dynamics(reopen.report.results[1]).coverage.complete).toBe(true);
    for (const i of [1, 2]) delete job.operations[i].rhythm.stanceFit;
    const comparison = (await runJob(sampler, job)).report;
    const prior = gait(comparison.results[3]).observations;
    expect(comparison.ok).toBe(true);
    expect(rows.map((q) => [q.side, q.from, q.to])).toEqual(
      prior.map((q) => [q.side, q.from, q.to]),
    );
    expect(median(rows.map((q) => q.earlyBendDeg))).toBeLessThan(
      median(prior.map((q) => q.earlyBendDeg)),
    );
    expect(median(rows.map((q) => q.laterBendDeg))).toBeGreaterThan(
      median(prior.map((q) => q.laterBendDeg)),
    );
    expect(median(prior.map((q) => q.shoulderShift.towardFootMm))).toBeLessThan(0);
  }, 120000);
  it.each([
    {
      fps: 60,
      end: 182,
      steps: 4,
      distance: 1.72,
      substeps: 4,
      wristTravelM: 0.276,
      seed: 1216,
      cycle: false,
    },
    {
      fps: 30,
      end: 81,
      steps: 6,
      distance: 4.08,
      substeps: 2,
      wristTravelM: 0.5,
      seed: 1532,
      cycle: true,
    },
  ])(
    'respects both rolling traction and the loop seam in a $steps step take',
    ({ fps, end, substeps, steps, distance, wristTravelM, seed, cycle }) => {
      const r = runOperations(fresh(fps, end), sampler, [
        { op: 'rules', physics: { substeps } },
        {
          op: 'walk',
          drive: 'overground',
          steps,
          cycle,
          lead: 'l',
          distance,
          rhythm: { seed, variation: 0.7, transfer: 1, stanceFit: 1, wristTravelM, favor: 'r' },
        },
        { op: 'audit' },
      ]);
      expect(r.ok).toBe(true);
      const p = dynamics(r.results.at(-1));
      expect(p.coverage.complete).toBe(true);
      expect(p.distributionCounts.solved).toBe(end * substeps + (cycle ? 1 : -1));
    },
    60000,
  );
  it('fades the fit at a brisk pace and checks the short heel contact at full density', () => {
    const r = runOperations(fresh(30, 159), sampler, [
      { op: 'rules', physics: { substeps: 4 } },
      {
        op: 'walk',
        drive: 'overground',
        steps: 'auto',
        lead: 'r',
        distance: 7.34,
        rhythm: { seed: 669, variation: 0.57, transfer: 1, stanceFit: 1, wristTravelM: 0.37 },
      },
      { op: 'audit' },
    ]);
    expect(r.ok).toBe(true);
    expect(r.results[1]).toMatchObject({
      drive: { rhythm: { stanceFit: 1, effectiveStanceFit: 0 } },
    });
    expect(dynamics(r.results.at(-1)).distributionCounts).toEqual({
      solved: 635,
      infeasible: 0,
      unresolved: 0,
    });
  }, 60000);
});

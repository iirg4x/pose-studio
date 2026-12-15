import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { blankProject } from '../src/core/assets';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { PoseSampler } from '../src/agent/poseSampler';
import type { inspectGait } from '../src/agent/inspectGait';
import { planWalk } from '../src/agent/planWalk';
import { rollTiming } from '../src/agent/footRoll';
import type { validateMotion } from '../src/agent/validation';

let sampler: PoseSampler;
beforeAll(async () => {
  sampler = await loadAgentRig(Uint8Array.from(await readFile('public/assets/manny.glb')).buffer);
});
const gait = (op: unknown) => (op as ReturnType<typeof inspectGait>).review.rhythm.footwork;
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

describe('overground foot roll', () => {
  it('keeps authored marks, responds to available samples and validates the blend', () => {
    const options = {
      distance: 1.514,
      steps: 2,
      lead: 'r' as const,
      cycle: true,
      clearance: 0.028,
    };
    // Keep the support model fixed. Switching transfer also changes
    // which part of double support is used as the loop boundary.
    const rhythm = { transfer: 1, stanceFit: 1 };
    const base = planWalk({ ...options, rhythm }, 30, 32, 0);
    expect(planWalk({ ...options, rhythm: { footRoll: 1 } }, 30, 32, 0).steps).toEqual(base.steps);
    for (const footRoll of [0, 0.35, 1]) {
      const plan = planWalk({ ...options, rhythm: { ...rhythm, footRoll } }, 30, 32, 0);
      expect(plan.steps).toEqual(base.steps);
      expect(plan.operation.rhythm).toEqual({ ...rhythm, footRoll });
    }
    for (const footRoll of [-0.1, 1.1, NaN])
      expect(() => planWalk({ ...options, rhythm: { footRoll } }, 30, 32, 0)).toThrow(/footRoll/);
    expect(rollTiming(0.757, 1, 1, 120).amount).toBe(1);
    expect(rollTiming(0.757, 1, 1, 40).amount).toBeLessThan(rollTiming(0.757, 1, 1, 60).amount);
    expect(rollTiming(0.5, 1, 1, 120).amount).toBe(0);
  });
  it('measures the landing, transfer, shoe clearance and release on a saved eight-step cycle', async () => {
    const job = JSON.parse(await readFile('docs/agent/foot-roll.json', 'utf8'));
    const { report, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(report.ok).toBe(true);
    expect(report.results[2]).toMatchObject({ drive: { rhythm: { effectiveFootRoll: 1 } } });
    expect(dynamics(report.results.at(-1)).distributionCounts).toEqual({
      solved: 509,
      infeasible: 0,
      unresolved: 0,
    });
    const checked = report.results[3] as ReturnType<typeof inspectGait>;
    const observed = gait(checked);
    expect(checked.steps.every((q) => q.landing?.sampleHz === 120)).toBe(true);
    expect(checked.steps.every((q) => q.landing!.knee.mps2 < 25)).toBe(true);
    const rows = observed.observations;
    expect(rows).toHaveLength(8);
    expect(observed.reference).not.toBeNull();
    expect(rows.every((q) => q.clearance && q.clearance.mm > 0 && q.clearance.mm < 25)).toBe(true);
    for (const q of rows) {
      expect(q.strike.frame).toBe(q.from);
      expect(q.release.ankleRiseMm).toBeGreaterThan(q.push.ankleRiseMm);
      expect(q.swing.ankleRiseMm).toBeGreaterThan(q.release.ankleRiseMm);
      expect(q.cues.every((c) => c.frame >= 0 && c.frame <= 127)).toBe(true);
    }
    const reopened = await runJob(
      sampler,
      { operations: [{ op: 'gait' }, { op: 'audit' }] },
      output,
      report.clipId,
    );
    expect(gait(reopened.report.results[0])).toEqual(observed);
    expect((reopened.report.results[0] as ReturnType<typeof inspectGait>).steps).toEqual(
      checked.steps,
    );
    expect(dynamics(reopened.report.results[1]).coverage.complete).toBe(true);
    for (const j of [1, 2]) delete job.operations[j].rhythm.footRoll;
    const previous = (await runJob(sampler, job)).report;
    expect(previous.ok).toBe(true);
    const before = gait(previous.results[3]).observations;
    expect(rows.map((q) => [q.from, q.to, q.side])).toEqual(
      before.map((q) => [q.from, q.to, q.side]),
    );
    const peak = (a: typeof rows) => median(a.map((q) => q.peakYield.changeDeg));
    expect(peak(rows)).toBeLessThan(peak(before));
    expect(median(rows.map((q) => q.earlyYield.changeDeg))).toBeLessThan(
      median(before.map((q) => q.earlyYield.changeDeg)),
    );
  }, 120000);
  it('smooths a brief catch before the second heel arrives in a high-rate finite take', () => {
    const result = runOperations(fresh(60, 182), sampler, [
      { op: 'rules', physics: { substeps: 4 } },
      {
        op: 'walk',
        drive: 'overground',
        steps: 4,
        distance: 1.72,
        lead: 'l',
        rhythm: { footRoll: 1, wristTravelM: 0.276, seed: 1216, variation: 0.7, favor: 'r' },
      },
      { op: 'gait' },
      { op: 'audit' },
    ]);
    expect(result.ok).toBe(true);
    expect(dynamics(result.results.at(-1)).distributionCounts).toEqual({
      solved: 727,
      infeasible: 0,
      unresolved: 0,
    });
    const step = (result.results[2] as ReturnType<typeof inspectGait>).steps[1];
    expect(step).toMatchObject({ side: 'r', land: 85, landing: { sampleHz: 240 } });
    expect(step.landing!.knee.mps2).toBeLessThan(40);
    expect(step.landing!.knee.mps2).toBeGreaterThan(1);
  }, 60000);
  it.each([
    { i: 16, fps: 20, end: 68, distance: 4, steps: 6, wristTravelM: 0.34 },
    { i: 34, fps: 30, end: 32, distance: 1.514, steps: 2, wristTravelM: 0.56 },
    { i: 40, fps: 30, end: 126, distance: 5.84, steps: 8, wristTravelM: 0.5 },
  ])(
    'keeps the $fps fps cycle continuous across frame $end at two samples per frame',
    ({ i, fps, end, distance, steps, wristTravelM }) => {
      const r = runOperations(fresh(fps, end), sampler, [
        { op: 'rules', physics: { substeps: 2 } },
        {
          op: 'walk',
          cycle: true,
          lead: 'r',
          drive: 'overground',
          distance,
          steps,
          rhythm: {
            footRoll: 1,
            seed: i * 79 + 31,
            favor: 'l',
            variation: i % 4 === 0 ? 0.88 : 0.7,
            wristTravelM,
          },
        },
        { op: 'audit' },
      ]);
      expect(r.ok).toBe(true);
      expect(dynamics(r.results.at(-1)).coverage.complete).toBe(true);
    },
    60000,
  );
});

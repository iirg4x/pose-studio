import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { blankProject } from '../src/core/assets';
import { sample } from '../src/core/model';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { inspectGait } from '../src/agent/inspectGait';
import type { PoseSampler } from '../src/agent/poseSampler';
import type { validateMotion } from '../src/agent/validation';
import { caseGrip } from '../src/agent/carry';
import { planWalk } from '../src/agent/planWalk';
import { wristTarget } from '../src/agent/wristPath';

let sampler: PoseSampler;
beforeAll(async () => {
  sampler = await loadAgentRig(Uint8Array.from(await readFile('public/assets/manny.glb')).buffer);
});
const fresh = () => ({
  project: { ...blankProject(sampler.rig.restControls), fps: 30, end: 32 },
  frame: 0,
  drafts: {},
});
const marks = { cycle: true, lead: 'r' as const, distance: 1.43 };
const readGait = (x: unknown) => (x as ReturnType<typeof inspectGait>).review;
const readForces = (x: unknown) => (x as ReturnType<typeof validateMotion>).physics!;
const inspections = [{ op: 'gait' }, { op: 'audit' }];

describe('fitted arm trajectories', () => {
  it.each([0.21, 0.26, 0.37, 0.48, 0.56])(
    'follows a %s m request through the stride seam',
    (travel) => {
      const curve = Array.from({ length: 401 }, (_, j) => wristTarget(j / 400, travel));
      const zs = curve.map((p) => p.forward);
      expect(Math.abs(Math.max(...zs) - Math.min(...zs) - travel)).toBeLessThan(0.004);
      for (const key of ['forward', 'outward', 'bend', 'swivel'] as const) {
        expect(curve[0][key]).toBeCloseTo(curve[400][key], 10);
        expect(wristTarget(-0.001, travel)[key]).toBeCloseTo(wristTarget(0.999, travel)[key], 10);
      }
      expect(curve[0].forward).toBeLessThan(0);
      expect(curve[200].forward).toBeGreaterThan(0);
      expect(curve[200].outward).toBeLessThan(curve[0].outward);
      expect(curve[200].bend).toBeGreaterThan(curve[0].bend);
    },
  );
  it('passes the target through a plan, without changing footprints or accepting competing controls', () => {
    const plain = planWalk(marks, 30, 32, 0);
    const next = planWalk({ ...marks, rhythm: { wristTravelM: 0.37 } }, 30, 32, 0);
    expect(next.steps).toEqual(plain.steps);
    expect(next.operation.rhythm).toEqual({ wristTravelM: 0.37 });
    for (const rhythm of [
      { wristTravelM: 0.37, armSwing: 1 },
      { wristTravelM: 0.2 },
      { wristTravelM: 0.57 },
      { wristTravelM: NaN },
    ]) {
      expect(() => planWalk({ ...marks, rhythm }, 30, 32, 0)).toThrow(/wristTravelM/);
    }
  });
  it('bakes free-arm rotations while leaving the other hand with the load', () => {
    const clip = fresh();
    const walk = planWalk(
      { ...marks, rhythm: { wristTravelM: 0.37, variation: 0 }, carry: { side: 'l', massKg: 5 } },
      30,
      32,
      0,
    );
    const r = runOperations(clip, sampler, [walk.operation, ...inspections]);
    expect(r.ok).toBe(true);
    const audit = readForces(r.results.at(-1));
    expect(audit.coverage.complete).toBe(true);
    expect(audit.boxes![0].maxAttachmentErrorMm).toBeLessThan(0.1);
    const gait = readGait(r.results[1]);
    expect(gait.referenceExcluded).toBe('loaded');
    const hands = gait.rhythm.wrists;
    expect(hands).toHaveLength(2);
    expect(hands.find((q) => q.loaded)?.side).toBe('l');
    const free = hands.find((q) => !q.loaded)!;
    expect(free.side).toBe('r');
    expect(Math.abs(free.travelMm - 370)).toBeLessThan(25);
    for (const frame of [0, 5, 16, 24, 32])
      expect(sample(r.project.tracks.hand_l, frame).grip).toEqual(caseGrip);
    expect(sample(clip.project.tracks.hand_l, 16).grip).toEqual([0, 0, 0, 0, 0]);
  }, 60000);
  it('measures the actual peak frames and ranges on both sides after reopening the dense example', async () => {
    const job = JSON.parse(await readFile('docs/agent/wrist-path.json', 'utf8'));
    const { report: r, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(r.ok).toBe(true);
    expect(readForces(r.results.at(-1)).distributionCounts).toEqual({
      solved: 517,
      infeasible: 0,
      unresolved: 0,
    });
    const wrists = readGait(r.results[3]).rhythm.wrists;
    expect(wrists).toHaveLength(8);
    for (const w of wrists) {
      expect(w.loaded).toBe(false);
      expect(w.travelMm).toBeCloseTo(w.forward.mm - w.trailing.mm, 4);
      expect(w.nearest.mm).toBeGreaterThan(150);
      expect(w.lateralMm).toBeLessThan(70);
      expect(w.forward.frame).toBeGreaterThanOrEqual(0);
      expect(w.trailing.frame).toBeLessThanOrEqual(job.create.end);
    }
    const values = wrists.map((w) => w.travelMm).sort((a, b) => a - b);
    expect(Math.abs((values[3] + values[4]) / 2 - 370)).toBeLessThan(10);
    const mean = (side: 'l' | 'r') =>
      wrists.filter((w) => w.side === side).reduce((s, w) => s + w.travelMm / 4, 0);
    expect(mean('r')).toBeGreaterThan(mean('l'));
    const next = await runJob(sampler, { operations: inspections }, output, r.clipId);
    expect(next.report.ok).toBe(true);
    expect(readGait(next.report.results[0]).rhythm.wrists).toEqual(wrists);
  }, 60000);
});

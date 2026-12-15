import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { PoseSampler } from '../src/agent/poseSampler';
import { runOperations } from '../src/agent/commands';
import type { inspectGait } from '../src/agent/inspectGait';
import { planWalk } from '../src/agent/planWalk';
import { walkCurve, leftOf } from '../src/agent/walkCurve';
import { fitPath } from '../src/agent/gaitFit';
import type { validateMotion } from '../src/agent/validation';
import { blankProject } from '../src/core/assets';
import { sample } from '../src/core/model';

describe('a walk around a corner', () => {
  it('keeps the route at unit speed by distance with continuous heading and mirrored marks', () => {
    const make = (sign: number) =>
      walkCurve({ yawDeg: 110 * sign, fromM: 0.7, toM: 5.7 }, 6.8, 0.66);
    const l = make(1),
      r = make(-1);
    expect(l.angle(0.7)).toBe(0);
    expect(l.angle(5.7)).toBe(110);
    expect(l.curvature(0.7)).toBe(0);
    expect(l.curvature(5.7)).toBe(0);
    let len = 0;
    for (let i = 0; i <= 340; i++) {
      const s = i / 50,
        a = l.center(s),
        b = r.center(s);
      expect(a.x).toBeCloseTo(-b.x, 9);
      expect(a.z).toBeCloseTo(b.z, 9);
      if (i) len += a.distanceTo(l.center(s - 0.02));
      const off = a.clone().addScaledVector(leftOf(l.angle(s)), 0.095);
      expect(l.project(off)).toBeCloseTo(s, 6);
      expect(
        l
          .center(s + 1e-5)
          .sub(l.center(s - 1e-5))
          .multiplyScalar(5e4)
          .distanceTo(l.dir(s)),
      ).toBeLessThan(1e-6);
      expect(l.mark(s, 0.09, 0.7).distanceTo(l.mark(s, -0.09, 0.7))).toBeCloseTo(0.18, 9);
    }
    expect(len).toBeCloseTo(6.8, 4);
  });
  it('retries infeasible counts but preserves errors about the input', () => {
    const route = { distance: 3.1, turn: { yawDeg: 90 } };
    const v = planWalk(route, 30, 128, 0.2);
    expect(v.endYawDeg).toBe(90);
    expect(v.displacement![0]).toBeCloseTo(v.displacement![2], 7);
    expect(v.steps.at(-1)!.yawDeg).toBe(90);
    expect(v.steps.at(-1)!.to[1]).toBe(0.2);
    for (const turn of [
      null,
      [],
      { yawDeg: 0 },
      { yawDeg: 200 },
      { yawDeg: 40, liftM: 1 },
      { yawDeg: 50, fromM: 2, toM: 1 },
      { yawDeg: 10, toM: 4 },
    ]) {
      expect(() => planWalk({ ...route, turn: turn as never }, 30, 128, 0)).toThrow();
    }
    expect(() =>
      planWalk({ ...route, turn: { yawDeg: 110, fromM: 1, toM: 2 } }, 30, 128, 0),
    ).toThrow(/Spread the turn/);
    expect(() => planWalk({ ...route, cycle: true }, 30, 128, 0)).toThrow(/start-to-stop/);
    expect(() => planWalk({ ...route, rhythm: { seed: 0.5 } }, 30, 128, 0)).toThrow(
      /^Use an integer seed/,
    );
  });
  it('solves a third-difference penalty with the same locked boundaries', () => {
    const v = [0, 0, 0, 0, 0.035, 0.1, 0.18, 0.2, 0.2, 0.2, 0.2];
    const apply = (j: number) =>
      fitPath(
        v,
        v.map(() => Infinity),
        60,
        0.025,
        v.map((_, i) => i <= 3 || i >= 7),
        j,
      );
    const a = apply(0),
      b = apply(0.024);
    const jerk = (x: number[]) =>
      x.slice(3).reduce((s, u, i) => s + (u - 3 * x[i + 2] + 3 * x[i + 1] - x[i]) ** 2, 0);
    expect(jerk(b)).toBeLessThan(jerk(a));
    for (const i of [0, 1, 2, 3, 7, 8, 9, 10]) expect(b[i]).toBeCloseTo(v[i], 5);
    // Check the normal equations independently of the band factorization.
    const residual = b.map((x, i) => (x - v[i]) * (i <= 3 || i >= 7 ? 1e7 : 1));
    for (const [coef, w] of [
      [[1, -2, 1], (60 * 0.025) ** 4],
      [[-1, 3, -3, 1], (60 * 0.024) ** 6],
    ] as const) {
      for (let i = 0; i <= v.length - coef.length; i++) {
        const d = coef.reduce<number>((s, c, j) => s + c * b[i + j], 0);
        coef.forEach((c, j) => {
          residual[i + j] += w * c * d;
        });
      }
    }
    expect(Math.max(...residual.map(Math.abs))).toBeLessThan(1e-7);
  });
});

let sampler: PoseSampler;
beforeAll(async () => {
  const file = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
  );
});
const fresh = (end: number, fps = 30) => ({
  project: { ...blankProject(sampler.rig.restControls), fps, end },
  frame: 0,
  drafts: {},
});
const physics = (r: { results: unknown[] }) =>
  (r.results.at(-1) as ReturnType<typeof validateMotion>).physics!;
describe('solved turns on Manny', () => {
  it('turns the face ahead of the hips without applying straight-walk cues to the bend, including after reopen', async () => {
    const job = JSON.parse(await readFile('docs/agent/corner.json', 'utf8'));
    const { report: r, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(r.ok).toBe(true);
    const plan = r.results[1] as ReturnType<typeof planWalk>;
    expect(r.results[2]).toMatchObject({
      steps: plan.steps,
      drive: { pathLengthM: 5.87, turn: { yawDeg: -90 } },
    });
    const g = r.results[3] as ReturnType<typeof inspectGait>;
    expect(g.route.rootPathM).toBeCloseTo(5.87, 3);
    expect(g.route.turnDeg).toBeCloseTo(-90, 4);
    expect(g.route.displacementM[0]).toBeCloseTo(plan.displacement![0], 4);
    expect(g.route.displacementM[2]).toBeCloseTo(plan.displacement![2], 4);
    expect(g.review.turning!.length).toBeGreaterThan(2);
    expect(g.review.strides).toHaveLength(0);
    expect(g.review.meanDeparture).toBeNull();
    expect(g.steps.some((x) => x.headingDeg.face < x.headingDeg.root - 8)).toBe(true);
    expect(physics(r)).toMatchObject({
      coverage: { complete: true, gaps: [] },
      distributionCounts: { solved: 361 },
      warnings: [],
    });
    const { report: open } = await runJob(
      sampler,
      { operations: [{ op: 'gait' }, { op: 'audit', trace: true }] },
      output,
      r.clipId,
    );
    expect(open.ok).toBe(true);
    expect(open.results[0]).toEqual(g);
    expect(physics(open).samples).toEqual(physics(r).samples);
  }, 120000);
  it('keeps root rotation continuous beyond 90 degrees and preserves planted tracks under a directed glance', () => {
    const p = fresh(181);
    const made = runOperations(p, sampler, [
      {
        op: 'walk',
        drive: 'overground',
        distance: 5.87,
        steps: 'auto',
        lead: 'r',
        turn: { yawDeg: 115 },
        rhythm: { seed: 663, variation: 0.88, favor: 'l' },
      },
    ]);
    expect(made.ok).toBe(true);
    expect(physics(made).coverage.complete).toBe(true);
    const track = made.project.tracks.root;
    expect(track.rotationOrder).toBe('YXZ');
    let prev = new Quaternion();
    for (let i = 0; i <= 362; i++) {
      const q = new Quaternion(...sample(track, i / 2).q);
      expect(prev.angleTo(q)).toBeLessThan(0.06);
      prev = q;
    }
    expect(
      prev.angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (115 * Math.PI) / 180)),
    ).toBeLessThan(1e-5);
    const base = { ...p, project: made.project };
    const edit = runOperations(base, sampler, [
      {
        op: 'glance',
        from: 85,
        arrive: 98,
        leave: 110,
        to: 128,
        target: [4.1, 1.63, 3.4],
        attention: 0.8,
      },
      { op: 'audit' },
    ]);
    expect(edit.results[0]).toMatchObject({
      controls: expect.arrayContaining(['hips', 'chest', 'head']),
    });
    expect(edit.ok).toBe(true);
    expect(physics(edit).coverage.complete).toBe(true);
    for (const k of ['foot_l', 'foot_r', 'root', 'toe_l', 'toe_r'] as const)
      expect(edit.project.tracks[k]).toEqual(made.project.tracks[k]);
  }, 120000);
  it('resolves a short heel-supported turn at 60 fps, including the sample after toe-off', () => {
    const r = runOperations(fresh(192, 60), sampler, [
      {
        op: 'walk',
        drive: 'overground',
        distance: 1.78,
        steps: 'auto',
        turn: { yawDeg: 42 },
        lead: 'r',
        rhythm: { seed: 979, variation: 0.88, favor: 'l' },
      },
    ]);
    expect(r.ok).toBe(true);
    expect(physics(r)).toMatchObject({
      coverage: { complete: true, gaps: [] },
      distributionCounts: { solved: 383, unresolved: 0, infeasible: 0 },
    });
  }, 120000);
  it('does not silently ignore a turn in other stepping modes', () => {
    expect(() =>
      runOperations(fresh(128), sampler, [
        { op: 'walk', drive: 'timed', steps: 6, distance: 3.1, turn: { yawDeg: -45 } },
      ]),
    ).toThrow(/overground/);
  });
});

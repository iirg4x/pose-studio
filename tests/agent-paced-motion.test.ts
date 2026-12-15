import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion } from 'three';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { inspectGait } from '../src/agent/inspectGait';
import type { planWalk } from '../src/agent/planWalk';
import type { glance } from '../src/agent/look';
import type { PoseSampler } from '../src/agent/poseSampler';
import type { validateMotion } from '../src/agent/validation';
import { blankProject } from '../src/core/assets';
import { clone, sample } from '../src/core/model';

let sampler: PoseSampler;
beforeAll(async () => {
  const file = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
  );
});
const job = async (name: string) =>
  JSON.parse(await readFile('docs/agent/' + name + '.json', 'utf8'));
const fresh = (end = 129, fps = 30) => ({
  project: { ...blankProject(sampler.rig.restControls), fps, end },
  frame: 0,
  drafts: {},
});
const run = (ops: unknown[], clip = fresh()) => runOperations(clip, sampler, ops);
type Report = { results: unknown[] };
const check = (report: Report) =>
  (report.results.at(-1) as ReturnType<typeof validateMotion>).physics!;
const gait = (report: Report) =>
  report.results.find((q) => (q as { op: string }).op === 'gait') as ReturnType<typeof inspectGait>;

describe('motion with a changing pace', () => {
  it('plans on a copy without touching original animation, preview or validation state', async () => {
    const p = fresh(),
      example = await job('rhythm');
    const key = { op: 'key', frame: 19, controls: { head: { rotationDeg: [0, 15, 0] } } };
    const source = { ...p, project: run([key], p).project };
    const saved = clone(source);
    const r = run([example.operations[1]], source);
    expect(r.edited).toBe(false);
    expect(r.checked).toBe(null);
    expect(r.project).toEqual(saved.project);
    const planned = r.results[0] as ReturnType<typeof planWalk>;
    expect(planned.operation.steps).toBe(8);
    expect(() => run([planned.operation], source)).toThrow(/Preserving|fresh/);
    expect(source).toEqual(saved);
    expect(() => run([{ op: 'walk', steps: 'auto', drive: 'spring', distance: 5.52 }])).toThrow(
      /overground/,
    );
    expect(() => run([{ op: 'walk', drive: 'timed', distance: 2, steps: 4, rhythm: {} }])).toThrow(
      /overground/,
    );
    expect(() => run([{ op: 'planWalk', distance: 5.52, rate: 'oops' }])).toThrow();
  });
  it('executes the preview on Manny and preserves its distinct strides and full support across reopen', async () => {
    const demo = await job('rhythm');
    const { report: r, output } = await runJob(sampler, demo, undefined, undefined, true);
    expect(r).toMatchObject({ ok: true, checked: 'clip', end: 129 });
    const plan = r.results[1] as ReturnType<typeof planWalk>;
    expect(r.results[2]).toMatchObject({
      steps: plan.steps,
      drive: { cycle: true, rhythm: { seed: 23 }, peakCounterturnDeg: expect.any(Number) },
    });
    const g = gait(r);
    expect(g.steps).toHaveLength(8);
    expect(g.review.strides).toHaveLength(8);
    const { intervalMs, lengthM, pairs } = g.review.rhythm;
    expect(intervalMs!.count).toBe(8);
    expect(intervalMs!.sd).toBeGreaterThan(0);
    expect(lengthM!.sd).toBeGreaterThan(0);
    expect(pairs).toHaveLength(6);
    expect(pairs.some((q) => q.wristMm > 2)).toBe(true);
    expect(pairs.some((q) => q.kneeDeg > 0.5)).toBe(true);
    expect(check(r)).toMatchObject({
      loopTravel: [0, 0, 5.52],
      dynamicSamples: 259,
      effortSamples: 259,
      coverage: { complete: true, gaps: [] },
      distributionCounts: { solved: 259, infeasible: 0, unresolved: 0 },
      warnings: [],
    });
    const { report: reload } = await runJob(
      sampler,
      { operations: [{ op: 'gait' }, { op: 'audit', trace: true }] },
      output,
      r.clipId,
    );
    expect(reload.ok).toBe(true);
    expect(gait(reload)).toEqual(g);
    expect(check(reload).samples).toEqual(check(r).samples);
  }, 120000);
  it('keeps a short fast loop smooth through the wrap and solves toe-off loads', () => {
    const r = run(
      [
        {
          op: 'walk',
          drive: 'overground',
          distance: 2.83,
          cycle: true,
          lead: 'l',
          steps: 4,
          rhythm: { seed: 2322, variation: 0.7, favor: 'r' },
        },
      ],
      fresh(43, 24),
    );
    expect(r.ok).toBe(true);
    expect(check(r).distributionCounts).toEqual({ solved: 87, infeasible: 0, unresolved: 0 });
  }, 60000);
  it('reports missing effort at the actual frames, including without trace', () => {
    const r = run(
      [
        {
          op: 'rules',
          physics: {
            massKg: 75,
            contacts: [{ effector: 'foot_l', from: 0, to: 4, patch: 'heel' }],
          },
        },
        { op: 'audit' },
      ],
      fresh(4),
    );
    expect(r.ok).toBe(false);
    const p = check(r);
    expect(p).not.toHaveProperty('samples');
    expect(p.coverage.complete).toBe(false);
    expect(p.coverage.gaps.length).toBeGreaterThan(0);
    expect(p.coverage.gaps[0]).toMatchObject({ frame: expect.any(Number), support: ['foot_l'] });
  });
});

describe('directing a glance', () => {
  it('turns toward a fixed mark then returns to the walking pose without replacing its footsteps', async () => {
    const example = await job('glance');
    const [rules, walk, look, inspect, audit] = example.operations;
    const src = fresh(example.create.end);
    const made = run([rules, walk], src);
    expect(made.ok).toBe(true);
    const base = { ...src, project: made.project };
    const saved = clone(base);
    const r = run([look, inspect, audit], base);
    expect(r.ok).toBe(true);
    expect(r.edited).toBe(true);
    const d = r.results[0] as ReturnType<typeof glance>;
    expect(d.peak!.turnDeg).toBeGreaterThan(42);
    expect(d.peak!.frame).toBeGreaterThan(d.arrive!);
    expect(d.peak!.frame).toBeLessThan(look.to);
    expect(d.worst.errorDeg).toBeLessThan(12);
    expect(d.controls).toEqual(
      expect.arrayContaining(['hips', 'spine_02', 'chest', 'neck_01', 'head']),
    );
    expect(check(r)).toMatchObject({
      coverage: { complete: true, gaps: [] },
      distributionCounts: { solved: 431, infeasible: 0, unresolved: 0 },
      warnings: [],
    });
    expect(check(r).peak.driftMm).toBeLessThan(0.02);
    for (const name of [
      'root',
      'foot_l',
      'foot_r',
      'toe_l',
      'toe_r',
      'hand_l',
      'hand_r',
      'camera',
    ] as const)
      expect(r.project.tracks[name]).toEqual(saved.project.tracks[name]);
    for (const name of ['head', 'neck_01', 'chest'] as const)
      for (const f of [0, look.from - 1, look.from, look.to, look.to + 1, example.create.end]) {
        const a = sample(saved.project.tracks[name], f),
          b = sample(r.project.tracks[name], f);
        expect(new Quaternion(...a.q).angleTo(new Quaternion(...b.q))).toBeLessThan(1e-6);
      }
    expect(r.project.physicalModel).toEqual(saved.project.physicalModel);
    expect(base).toEqual(saved);
  }, 140000);
  it('rejects malformed windows and can target a standalone body shot', () => {
    const shot = { op: 'glance', from: 6, to: 37, target: [1.4, 1.4, 2.1] };
    const result = run([shot], fresh(40));
    expect(result.ok).toBe(true);
    expect(result.results[0]).toMatchObject({
      peak: { frame: expect.any(Number), turnDeg: expect.any(Number) },
    });
    for (const opt of [
      { from: 7.5 },
      { arrive: 7 },
      { arrive: 30, leave: 20 },
      { to: 41 },
      { target: [1, 2] },
      { attention: 1.1 },
      { preserveSupport: true },
    ])
      expect(() => run([{ ...shot, ...opt }], fresh(40))).toThrow();
  });
});

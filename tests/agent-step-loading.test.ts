import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { baseCurve, type Curve } from '../src/core/curves';
import { blankProject } from '../src/core/assets';
import { clone, sample } from '../src/core/model';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { PoseSampler } from '../src/agent/poseSampler';
import type { validateMotion } from '../src/agent/validation';
import { fitPath } from '../src/agent/gaitFit';
import { heelShare } from '../src/agent/stepLoading';
import { supportTransfers, type SupportSample } from '../src/agent/supportTransfers';
import { continuousHandles } from '../src/agent/spline';
import { directTrack } from '../src/agent/worldTracks';

let sampler: PoseSampler;
beforeAll(async () => {
  const file = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
  );
});
const fresh = (end: number) => ({
  project: { ...blankProject(sampler.rig.restControls), fps: 30, end },
  frame: 0,
  drafts: {},
});
const dynamics = (r: { results: unknown[] }) =>
  (r.results.at(-1) as ReturnType<typeof validateMotion>).physics!;
const audit = { op: 'audit' };
const makeCurve = (v: number[]): Curve => ({
  keys: v.map((value, i) => ({
    value,
    frame: i / 4,
    interpolation: 'bezier',
    handle: 'free',
    left: [-0.08, -0.4],
    right: [0.04, 1.32],
  })),
  modifiers: [],
});

describe('load path and transfer reports', () => {
  it('recovers exact Bezier keys, including a constant interval next to a roll', () => {
    const c = makeCurve([12, 9, 6, 2, 0, 0, 0, 0, 1, 2]);
    for (const k of c.keys) expect(baseCurve(c, k.frame)).toBe(k.value);
    continuousHandles(c, false, 4, true);
    for (let i = 16; i <= 28; i++) expect(baseCurve(c, i / 16)).toBe(0);
    expect(baseCurve(c, 0.875)).toBeGreaterThan(0);
  });
  it('fits acceleration in physical units and makes no kick at either loading endpoint', () => {
    for (const hz of [24, 60, 120]) {
      const y = Array.from({ length: hz }, (_, i) => 0.93 + 0.23 * (i / hz) - 0.14 * (i / hz) ** 2);
      const out = fitPath(
        y,
        y.map(() => Infinity),
        hz,
        0.065,
        undefined,
        0,
        y.map(() => -0.28),
      );
      for (const [i, q] of out.entries()) expect(q).toBeCloseTo(y[i], 8);
    }
    const series = Array.from({ length: 101 }, (_, i) => heelShare(i / 100));
    expect(series[0]).toBe(0);
    expect(series.at(-1)).toBe(1);
    expect(series[20]).toBeCloseTo(0.353);
    expect(series.every((q, i) => !i || q >= series[i - 1])).toBe(true);
  });
  it('tracks the incoming side across the repeated endpoint and counts a seam once', () => {
    const row = (support: SupportSample['support'], l: number | null): SupportSample => ({
      support,
      load: l === null ? null : { l, r: 1 - l, bodyWeights: 1.2 },
    });
    const rows = [
      row('both', 0.6),
      row('both', 0.95),
      row('l', 1),
      row('both', 0.98),
      row('both', null),
      row('both', 0.04),
      row('r', 0),
      row('both', 0.1),
      row('both', 0.6),
    ];
    const t = supportTransfers(rows, 20, 2, true);
    expect(t).toHaveLength(2);
    expect(t[0]).toMatchObject({
      from: 1.5,
      to: 2.5,
      side: 'right',
      complete: false,
      missingFrames: [2],
      halfFrame: null,
      peakBodyWeights: null,
      arrivingFraction: null,
    });
    expect(t[1]).toMatchObject({
      from: 3.5,
      to: 0.5,
      side: 'left',
      wraps: true,
      durationMs: 50,
      complete: true,
      sampleCount: 3,
      halfFrame: 3.9,
      peakBodyWeights: 1.2,
      arrivingFraction: { early: 0.3, middle: 0.6, late: 0.81 },
    });
    expect(supportTransfers(rows, 20, 2, false)).toEqual([t[0]]);
    const both = row('both', 0.5),
      single = row('l', 1);
    expect(supportTransfers([both, both, both], 20, 2, true)).toEqual([]);
    expect(supportTransfers([single, both, single, both, row('none', null)], 20, 2, false)).toEqual(
      [],
    );
    expect(supportTransfers([single, both, row('r', 0)], 20, 2, false)[0]).toMatchObject({
      complete: false,
      arrivingFraction: null,
    });
  });
  it('rejects malformed blends at planning time, before any edits', () => {
    for (const transfer of [-1, 1.2, '1', null])
      expect(() =>
        runOperations(fresh(66), sampler, [
          { op: 'planWalk', cycle: true, distance: 2.7, rhythm: { transfer } },
        ]),
      ).toThrow(/transfer/);
  });
  it('reopens a guided multi-stride loop with the same force transfers at high temporal resolution', async () => {
    const example = JSON.parse(await readFile('docs/agent/foot-loading.json', 'utf8'));
    const { report: r, output } = await runJob(sampler, example, undefined, undefined, true);
    const q = dynamics(r);
    expect(r.ok).toBe(true);
    expect(q.sampleHz).toBe(120);
    expect(q.distributionCounts).toEqual({ solved: 517, infeasible: 0, unresolved: 0 });
    expect(q.transfers).toHaveLength(8);
    expect(q.transfers!.filter((t) => t.wraps)).toHaveLength(1);
    expect(
      q.transfers!.every(
        (t) =>
          t.complete &&
          t.halfFrame !== null &&
          t.arrivingFraction!.early < t.arrivingFraction!.late,
      ),
    ).toBe(true);
    const reopen = await runJob(sampler, { operations: [audit] }, output, r.clipId);
    expect(reopen.report.ok).toBe(true);
    expect(dynamics(reopen.report).samples).toBeUndefined();
    expect(dynamics(reopen.report).transfers).toEqual(q.transfers);
    const pass = await runJob(
      sampler,
      { operations: [{ op: 'refineWalk' }, audit] },
      output,
      r.clipId,
    );
    expect(pass.report.ok).toBe(true);
    expect(pass.report.results[0]).toMatchObject({
      reason: 'accepted',
      controls: expect.arrayContaining(['hips']),
      attempts: expect.arrayContaining([
        expect.objectContaining({ reason: 'accepted', strength: 0.3 }),
      ]),
    });
    expect(dynamics(pass.report).coverage.complete).toBe(true);
    // Compare solved loads with an otherwise identical unguided walk.
    for (const n of [1, 2]) delete example.operations[n].rhythm.transfer;
    const original = dynamics((await runJob(sampler, example)).report);
    const departure = (p: typeof q) =>
      p.transfers!.reduce((a, t) => a + Math.abs(t.arrivingFraction!.early - 0.353), 0) /
      p.transfers!.length;
    expect(departure(q)).toBeLessThan(departure(original) * 0.65);
  }, 120000);
  it('keeps the lift and landing times on a brisk odd-length loop without a calf velocity spike', () => {
    const request = {
      op: 'walk',
      drive: 'overground',
      cycle: true,
      steps: 6,
      lead: 'l',
      distance: 4.08,
      rhythm: { transfer: 1, seed: 1532, variation: 0.7, favor: 'r' },
    };
    const r = runOperations(fresh(81), sampler, [request, audit]);
    expect(r.ok).toBe(true);
    expect(dynamics(r).transfers).toHaveLength(6);
    expect(dynamics(r).coverage.complete).toBe(true);
  }, 120000);
  it('balances a fast approach with a line of heel contact and a braking step', () => {
    const r = runOperations(fresh(159), sampler, [
      { op: 'rules', physics: { substeps: 4 } },
      {
        op: 'walk',
        drive: 'overground',
        steps: 'auto',
        distance: 7.34,
        lead: 'r',
        rhythm: { seed: 669, variation: 0.57, transfer: 1 },
      },
      { op: 'audit', trace: true },
    ]);
    const q = dynamics(r);
    expect(r.ok).toBe(true);
    expect(q.distributionCounts).toEqual({ solved: 635, infeasible: 0, unresolved: 0 });
    expect(
      q.samples!.some(
        (a) => a.support.length === 2 && a.dynamics?.distribution?.status === 'solved',
      ),
    ).toBe(true);
  }, 120000);
  it.each([3, 4])(
    'edits a dense take at %i samples per frame without erasing off-grid work',
    (substeps) => {
      const a = runOperations(fresh(112), sampler, [
        { op: 'rules', physics: { substeps } },
        {
          op: 'walk',
          drive: 'overground',
          steps: 5,
          distance: 2.36,
          rhythm: { seed: 52, transfer: 1 },
        },
        audit,
      ]);
      expect(a.ok).toBe(true);
      const prior = { project: a.project, frame: 0, drafts: {} };
      const saved = clone(prior);
      const r = runOperations(prior, sampler, [
        {
          op: 'glance',
          from: 23,
          arrive: 38,
          leave: 52,
          to: 74,
          target: [-1.1, 1.58, 4.1],
          attention: 0.61,
        },
        {
          op: 'spine',
          points: [{ frame: 35 }, { frame: 54, twistDeg: 2 }, { frame: 83 }],
          additive: true,
          preserveSupport: true,
        },
        audit,
      ]);
      expect(prior).toEqual(saved);
      expect(r.ok).toBe(true);
      expect(dynamics(r).coverage.complete).toBe(true);
      expect(r.project.tracks.foot_l).toEqual(a.project.tracks.foot_l);
      expect(sample(r.project.tracks.head, 49 + 1 / substeps).q).not.toEqual(
        sample(a.project.tracks.head, 49 + 1 / substeps).q,
      );
      expect(sample(r.project.tracks.head, 94).q).toEqual(sample(a.project.tracks.head, 94).q);
      const curve = r.project.tracks.hips.curves!.px!;
      curve.keys.splice(1, 0, { ...curve.keys[0], frame: 0.125 });
      expect(() => directTrack(r.project, 'hips', 0, 112, false, substeps)).toThrow(/subframe/);
    },
    120000,
  );
});

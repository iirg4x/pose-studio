import { readFile } from 'node:fs/promises';
import { MathUtils, Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { blankProject } from '../src/core/assets';
import { decodeProject } from '../shared/project-codec.mjs';
import { validateLibrary } from '../src/core/library';
import { sample, type V3 } from '../src/core/model';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { gesture, GestureOptions } from '../src/agent/gesture';
import type { PoseSampler } from '../src/agent/poseSampler';
import type { validateMotion } from '../src/agent/validation';

let sampler: PoseSampler;
beforeAll(async () => {
  sampler = await loadAgentRig(Uint8Array.from(await readFile('public/assets/manny.glb')).buffer);
});
const fresh = (end = 80) => ({
  project: { ...blankProject(sampler.rig.restControls), fps: 30, end },
  drafts: {},
  frame: 0,
});
const wave: GestureOptions & { op: 'gesture' } = {
  op: 'gesture',
  kind: 'wave',
  side: 'r',
  from: 4,
  arrive: 25,
  leave: 56,
  to: 78,
  target: [-1.75, 1.52, 2.43],
};
const motion = (x: unknown) => x as ReturnType<typeof gesture>;
const dynamics = (x: unknown) => (x as ReturnType<typeof validateMotion>).physics!;

describe('aimed gestures', () => {
  it.each(['l', 'r'] as const)(
    'points the actual %s index toward a mark and restores the original arm',
    (side) => {
      const input = fresh();
      const target: V3 = [side === 'l' ? 1.75 : -1.75, 1.4, 2];
      const r = runOperations(input, sampler, [
        { ...wave, kind: 'point', side, target, requireDeg: 2 },
      ]);
      const q = motion(r.results[0]);
      expect(q.direction).toBe('index');
      expect(q.worst.errorDeg).toBeLessThan(2);
      expect(q.measured).toHaveLength(5);
      expect(q.fastest.speedMps).toBeGreaterThan(0.5);
      expect(q).not.toHaveProperty('sweep');
      expect(q).not.toHaveProperty('support');
      const clip = { ...input, project: r.project };
      const at = (name: string) => sampler.rig.position(name + '_' + side);
      for (const frame of [26, 38.5, 54]) {
        sampler.solve(clip, frame);
        const base = at('index_01');
        const error = at('index_03')
          .sub(base)
          .angleTo(new Vector3(...target).sub(base));
        expect(MathUtils.radToDeg(error)).toBeLessThan(2);
        const grip = sample(clip.project.tracks[`hand_${side}`], frame).grip;
        expect(grip[4] - grip[1]).toBeGreaterThan(0.55);
      }
      for (const frame of [0, 4, 78, 80]) {
        sampler.solve(input, frame);
        const a = at('index_03');
        sampler.solve(clip, frame);
        expect(a.distanceTo(at('index_03'))).toBeLessThan(0.000001);
      }
      expect(clip.project.tracks[side === 'l' ? 'wrist_r' : 'wrist_l']).toEqual(
        input.project.tracks[side === 'l' ? 'wrist_r' : 'wrist_l'],
      );
    },
  );
  it('measures independently delayed wrist sweeps on a three-substep grid', () => {
    const input = fresh();
    const go = (amplitude: number) =>
      motion(
        runOperations(input, sampler, [
          { op: 'rules', physics: { substeps: 3 } },
          { ...wave, beats: 2, amplitude },
        ]).results[1],
      );
    const small = go(0.5),
      large = go(1.12);
    expect(large.measured).toHaveLength(9);
    expect(large.measured[4].frame).toBeCloseTo(122 / 3, 5);
    expect(large.direction).toBe('palm');
    expect(large.sweep).toHaveLength(2);
    for (const [j, b] of large.sweep!.entries()) {
      expect(b.innerFrame).toBeGreaterThan(b.outerFrame);
      expect(b.spanM).toBeGreaterThan(1.8 * small.sweep![j].spanM);
    }
    expect(large.sweep![1].spanM).toBeLessThan(large.sweep![0].spanM);
  });
  it('preserves the source on bad targets, a miss, unsupported timings, locks, inactive controls and unknown fields', () => {
    const input = fresh();
    const original = JSON.stringify(input);
    for (const opts of [
      { kind: 'spin' },
      { side: 'middle' },
      { target: [NaN, 0, 0] },
      { target: [0, 1, -2] },
      { target: [0, 1.52, 0] },
      { arrive: 2 },
      { to: 84 },
      { to: 77.5 },
      { from: 24 },
      { leave: 20 },
      { kind: 'point', beats: 1 },
      { beats: 0 },
      { beats: 6 },
      { amplitude: Infinity },
      { amplitude: 0 },
      { requireDeg: 0 },
      { preserveSupport: 'yes' },
      { preserveSupport: true },
      { twirl: 1 },
    ])
      expect(() => runOperations(input, sampler, [{ ...wave, ...opts }])).toThrow();
    expect(() =>
      runOperations(input, sampler, [{ op: 'mode', limb: 'arm_r', mode: 'ik', frame: 0 }, wave]),
    ).toThrow(/inactive/);
    expect(JSON.stringify(input)).toBe(original);
    input.project.tracks.hand_r.keyLock = true;
    const locked = JSON.stringify(input);
    expect(() => runOperations(input, sampler, [wave])).toThrow(/locked/i);
    expect(JSON.stringify(input)).toBe(locked);
  });
  it('refits a loaded stance, yields in the spine, retains head direction and respects both hands and locked tracks', () => {
    const input = fresh(128);
    const w = runOperations(input, sampler, [
      { op: 'rules', physics: { massKg: 75 } },
      {
        op: 'walk',
        drive: 'overground',
        distance: 3.1,
        steps: 'auto',
        lead: 'r',
        rhythm: { seed: 31, variation: 0.7 },
        carry: { side: 'l', massKg: 6 },
      },
    ]);
    const base = { ...input, project: w.project };
    const op = {
      ...wave,
      from: 37,
      arrive: 58,
      leave: 92,
      to: 122,
      target: [-2.5, 1.55, 4.4] as V3,
    };
    expect(() => runOperations(base, sampler, [{ ...op, side: 'l' }])).toThrow(/occupied/);
    const g = runOperations(base, sampler, [op, { op: 'audit' }]);
    const e = motion(g.results[0]);
    expect(g.ok).toBe(true);
    expect(e.controls).toContain('chest');
    expect(e.support?.peakCounterturnDeg).toBeGreaterThan(0);
    expect(e.worst.errorDeg).toBeLessThan(2);
    const p = dynamics(g.results[1]);
    expect(p.distributionCounts.solved).toBe(255);
    expect(p.peak.driftMm).toBeLessThan(0.05);
    const result = { ...base, project: g.project };
    expect(result.project.tracks.hand_l).toEqual(base.project.tracks.hand_l);
    const head = () =>
      sampler.rig.bones.get('head')!.getWorldQuaternion(new Quaternion()).normalize();
    for (const f of [12, 36, 59, 60.5, 61, 90.5, 123]) {
      sampler.solve(base, f);
      const q = head();
      sampler.solve(result, f);
      expect(q.angleTo(head())).toBeLessThan(1e-5);
    }
    base.project.tracks.chest.keyLock = true;
    const locked = JSON.stringify(base);
    expect(() => runOperations(base, sampler, [op])).toThrow(/locked/i);
    expect(JSON.stringify(base)).toBe(locked);
  }, 120000);
  it('saves and reopens the complete loaded greeting with planted feet, a glance and two measured beats', async () => {
    const job = JSON.parse(await readFile('docs/agent/greeting.json', 'utf8'));
    const { report, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(report.ok).toBe(true);
    for (const i of [2, 3, 4, 6]) {
      const p = dynamics(report.results[i]);
      expect(p.coverage.complete).toBe(true);
      expect(p.distributionCounts.solved).toBe(863);
      expect(p.peak.gapMm).toBeLessThan(0.05);
    }
    const e = motion(report.results[4]);
    expect(e.sweep![0].spanM).toBeGreaterThan(0.15);
    expect(e.sweep![1].spanM).toBeGreaterThan(0.14);
    expect(e.worst.errorDeg).toBeLessThan(1);
    const saved = validateLibrary(await decodeProject(output!)).clips[0];
    expect(saved.project.physicalModel?.payloads?.[0].body).toBe('hand_l');
    const pass = await runJob(sampler, { operations: [{ op: 'audit' }] }, output, report.clipId);
    expect(pass.report.ok).toBe(true);
    expect(dynamics(pass.report.results[0]).peak).toEqual(dynamics(report.results.at(-1)).peak);
  }, 150000);
});

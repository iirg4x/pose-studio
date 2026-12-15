import { readFile } from 'node:fs/promises';
import { describe, expect, it, beforeAll } from 'vitest';
import { MathUtils, Quaternion, Vector3 } from 'three';
import { armTiming, armDirections } from '../src/agent/armTiming';
import { boneTiming } from '../src/agent/boneTiming';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { PoseSampler } from '../src/agent/poseSampler';
import { blankProject } from '../src/core/assets';

const axis = new Vector3(0.1, 0.6, 0.3).normalize();
const sample = (degrees: number, x = 0) => ({
  p: new Vector3(x, 0, 0),
  q: new Quaternion().setFromAxisAngle(axis, MathUtils.degToRad(degrees)),
});
const curve = (n: number, fn: (x: number) => number) =>
  Array.from({ length: n + 1 }, (_, i) => sample(fn(i / n)));
const ease = (t: number) => t * t * (3 - 2 * t);
const swing = (deg: number) =>
  new Vector3(Math.sin(MathUtils.degToRad(deg)), -Math.cos(MathUtils.degToRad(deg)), 0);
describe('time and velocity through a full motion', () => {
  it.each([24, 30, 60, 120])('separates eased and constant speed at %i Hz', (fps) => {
    const good = boneTiming(
      'spine_02',
      curve(fps, (x) => 18 * ease(x)),
      fps,
      'transition',
    );
    expect(good.failures).toEqual([]);
    const bad = boneTiming(
      'spine_02',
      curve(fps, (x) => 18 * x),
      fps,
      'transition',
    );
    expect(bad.failures.map((f) => f.rule)).toEqual(['noEaseIn', 'noEaseOut']);
    expect(bad.maxSpeed).toBeCloseTo(18, 4);
  });
  it.each([
    'clavicle_l',
    'thigh_r',
    'calf_l',
    'neck_02',
    'hand_l',
    'middle_01_l',
    'ball_l',
    'ik_hand_r',
    'pelvis',
    'spine_03',
  ])('catches a one-tick switch on %s', (id) => {
    const track = curve(60, (x) => (x > 0.4 ? 59 : 0));
    expect(
      boneTiming(id, track, 60, 'transition').failures.some(
        (f) => f.rule === 'whip' || f.rule === 'snap',
      ),
    ).toBe(true);
  });
  it('ignores a quaternion sign flip while testing local travel of rigid followers', () => {
    const path = curve(36, () => 0);
    path[12].q.set(0, 0, 0, -1);
    expect(boneTiming('thumb_02_l', path, 60, 'heldRun').failures).toEqual([]);
    path[12].p.y = 0.46;
    expect(
      boneTiming('thumb_02_l', path, 60, 'heldRun').failures.some((f) => f.rule === 'pop'),
    ).toBe(true);
  });
  it('separates a braced hand and an unresponsive leg', () => {
    const track = curve(60, () => 0);
    expect(boneTiming('hand_l', track, 60, 'heldRun').failures).toEqual([]);
    expect(boneTiming('foot_r', track, 60, 'run').failures[0].rule).toBe('locked');
    expect(boneTiming('lowerarm_l', track, 60, 'transition').failures).toEqual([]);
  });
  it('checks rotational and translation continuity across the seam', () => {
    const path = curve(36, (x) => 14 * ease(x));
    path.at(-1)!.p.y = 0.02;
    const result = boneTiming('thigh_l', path, 60, 'run');
    expect(result.failures.filter((f) => f.rule === 'seam').map((f) => f.unit)).toEqual([
      'deg',
      'm',
    ]);
  });
  it('detects either rigid elbow and abrupt speed reversal without penalizing smooth follow-through', () => {
    const signals = (fn: (x: number) => number) =>
      Array.from({ length: 73 }, (_, i) => swing(fn(i / 72)));
    const good = armTiming(
      signals((t) => 22 + 4 * Math.cos(2 * Math.PI * t)),
      120,
      'r',
      'heldRun',
    );
    expect(good.failures).toEqual([]);
    const frozen = armTiming(
      signals(() => 20),
      120,
      'l',
      'heldRun',
    );
    expect(frozen.failures[0]).toMatchObject({ id: 'lowerarm_l', rule: 'locked' });
    const linear = armTiming(
      signals((t) => 20 + 20 * Math.abs(t - 0.5)),
      120,
      'r',
      'heldRun',
    );
    expect(linear.failures.map((f) => f.rule)).toContain('noEaseOut');
    expect(
      armTiming(
        signals((t) => 20 + 23 * ease(t)),
        120,
        'r',
        'transition',
      ).failures,
    ).toEqual([]);
  });
  it('distinguishes a rapid switch from a normal change and reports source frames', () => {
    const r = boneTiming(
      'upperarm_l',
      curve(48, (x) => 20 * ease(Math.min(1, x * 8))),
      120,
      'transition',
      0.25,
      7,
    );
    expect(r.failures.some((f) => f.rule === 'fastTurn' && f.frame === 7)).toBe(true);
  });
  it('subtracts a rigid body turn and translation before measuring elbow flare', () => {
    const xs = [
      new Vector3(1, 0, 0),
      new Vector3(-1, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(1.3, -1, 0.1),
      new Vector3(-1.3, -1, 0.1),
    ];
    const read = (v: Vector3[]) => armDirections(v[0], v[1], v[2], v[3], v[4]);
    const v = read(xs);
    const turned = read(
      xs.map((p, i) =>
        p
          .clone()
          .applyAxisAngle(axis, 1.74)
          .add(i === 2 ? new Vector3() : new Vector3(4, -3, 12)),
      ),
    );
    expect(v.l.distanceTo(turned.l)).toBeLessThan(1e-10);
    expect(v.r.distanceTo(turned.r)).toBeLessThan(1e-10);
  });
});
let sampler: PoseSampler;
beforeAll(async () => {
  const bytes = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
});
describe('agent timing validation', () => {
  it('persists an opt-in check across save and reopen, tests every bone, and leaves static poses alone', async () => {
    const fresh = await runJob(
      sampler,
      { create: { end: 12, fps: 30 }, operations: [{ op: 'rules', motion: 'heldRun' }] },
      undefined,
      undefined,
      true,
    );
    expect(fresh.report.ok).toBe(false);
    const checked = await runJob(sampler, { operations: [{ op: 'validate' }] }, fresh.output);
    expect(checked.report.ok).toBe(false);
    const r = checked.report.results.at(-1);
    if (!r || r.op !== 'validate' || !r.timing) throw Error('Missing timing result');
    expect(r.timing.bones.map((b) => b.id)).toEqual([...sampler.rig.bones.keys()]);
    expect(r.timing.bones).toHaveLength(89);
    const single = await runJob(
      sampler,
      { operations: [{ op: 'validate', frame: 3 }] },
      fresh.output,
    );
    expect(single.report.ok).toBe(true);
    const clean = await runJob(
      sampler,
      { operations: [{ op: 'rules', motion: null }, { op: 'validate' }] },
      fresh.output,
    );
    expect(clean.report.ok).toBe(true);
  });
  it('leaves curve decisions to the author and preserves failures after a static fix', () => {
    const project = blankProject(sampler.rig.restControls);
    project.end = 8;
    const result = runOperations({ project, frame: 0, drafts: {} }, sampler, [
      { op: 'rules', motion: 'run' },
      { op: 'fix' },
    ]);
    expect(result.ok).toBe(false);
    expect(result.results.at(-1)).toMatchObject({
      op: 'fix',
      changes: [],
      blocked: expect.arrayContaining([expect.objectContaining({ id: 'calf_l' })]),
    });
    expect(result.project.tracks).toEqual(project.tracks);
  });
  it('rejects unknown profiles and single-frame timing requests', () => {
    const clip = { project: blankProject(sampler.rig.restControls), frame: 0, drafts: {} };
    expect(() => runOperations(clip, sampler, [{ op: 'validate', motion: 'unknown' }])).toThrow(
      /timing profile/i,
    );
    expect(() =>
      runOperations(clip, sampler, [{ op: 'validate', motion: 'heldRun', frame: 0 }]),
    ).toThrow(/whole clip/i);
  });
});

import { describe, expect, it } from 'vitest';
import { samplePose, simulate, solvePose } from '../src/rig/physics';
import type { Joint, MotionSettings, Vec3 } from '../src/rig/types';

const settings: MotionSettings = {
  fps: 30,
  gravity: 9.81,
  ground: 0,
  stiffness: 0.45,
  damping: 0.32,
  strength: 1,
};
const chain = (points: Vec3[]): Joint[] =>
  points.map((position, i) => ({ name: 'Link ' + i, position, parent: i - 1 }));
const rest: Vec3[] = [
  [0, 1, 0],
  [0.5, 1, 0],
  [1, 1, 0],
];
const joints = chain(rest);
function length(a: Vec3, b: Vec3) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function checkLength(points: Vec3[], bones: Joint[], tolerance = 0.002) {
  for (const [id, b] of bones.entries())
    if (b.parent >= 0) {
      expect(
        Math.abs(
          length(points[id], points[b.parent]) - length(b.position, bones[b.parent].position),
        ),
      ).toBeLessThan(tolerance);
    }
}
describe('Generic rig posing', () => {
  it('pulls a chain towards the target, bending even when perfectly straight', () => {
    const points = solvePose(joints, rest, 2, [0.6, 1, 0], [0]);
    expect(points[0]).toEqual(rest[0]);
    expect(points[2][0]).toBeCloseTo(0.6, 4);
    expect(Math.abs(points[1][2])).toBeCloseTo(0.4, 4);
    checkLength(points, joints);
  });
  it('clamps unreachable targets and repositions a grabbed pin without moving other pins', () => {
    const points = solvePose(joints, rest, 2, [0, 20, 0], [0, 2]);
    expect(points[0]).toEqual(rest[0]);
    expect(points[2][1]).toBeCloseTo(2, 2);
    checkLength(points, joints);
  });
  it('follows a tip through a nonhuman branch and keeps a second support planted', () => {
    const initial: Vec3[] = [
      [0, 1, 0],
      [-1, 1, 0],
      [1, 1, 0],
      [0, 2, 0],
      [0, 3, 0],
    ];
    const tree = chain(initial);
    tree[2].parent = tree[3].parent = 0;
    const points = solvePose(tree, initial, 4, [0, 2.5, 0.35], [1, 2]);
    expect(points[1]).toEqual(initial[1]);
    expect(points[2]).toEqual(initial[2]);
    expect(points[3][2]).not.toBe(0);
    checkLength(points, tree);
  });
  it('moves a free rig together when the root moves', () => {
    const points = solvePose(joints, rest, 0, [1, 2, 3], []);
    expect(points[2]).toEqual([2, 2, 3]);
    expect(rest[0]).toEqual([0, 1, 0]);
  });
  it('samples a second pose with unchanged segment lengths', () => {
    const upright: Vec3[] = [
      [0, 1, 0],
      [0, 1.5, 0],
      [0, 2, 0],
    ];
    const points = samplePose(
      joints,
      [
        { frame: 20, positions: upright },
        { frame: 0, positions: rest },
      ],
      10,
    );
    expect(points[0]).toEqual(rest[0]);
    checkLength(points, joints);
    expect(points[2][0]).toBeCloseTo(Math.SQRT1_2, 3);
  });
  it('rotates through a half-turn without collapsing or snapping a chain', () => {
    const reversed: Vec3[] = rest.map(([x, y, z]) => [-x, y, z]);
    const keys = [{ frame: 20, positions: reversed }];
    let last = rest;
    for (let frame = 1; frame <= 20; frame++) {
      const points = samplePose(joints, keys, frame);
      checkLength(points, joints);
      expect(length(last[2], points[2])).toBeLessThan(0.24);
      last = points;
    }
  });
  it('reaches a handle precisely through a long tentacle', () => {
    const initial: Vec3[] = Array.from({ length: 32 }, (_, i) => [(2 * i) / 31, 1, 0]);
    const target: Vec3 = [0.3, 0.4, 0.3];
    const points = solvePose(chain(initial), initial, 31, target, [0]);
    expect(length(points[31], target)).toBeLessThan(0.0001);
    checkLength(points, chain(initial), 0.0001);
  });
});
describe('Physics-assisted animation', () => {
  it('generates gravity and damped motion on a chain, leaving pins fixed', () => {
    const frames = simulate(joints, [], [0], 90, settings);
    expect(frames.length).toBe(91);
    expect(frames[10][2][1]).toBeLessThan(0.98);
    for (const pose of frames) {
      expect(pose[0]).toEqual(rest[0]);
      checkLength(pose, joints);
    }
    expect(frames).toEqual(simulate(joints, [], [0], 90, settings));
  });
  it('preserves input poses exactly, simulates after the last, and does not mutate inputs', () => {
    const target = solvePose(joints, rest, 2, [0.8, 1.5, 0], [0]);
    const keys = [
      { frame: 0, positions: rest },
      { frame: 12, positions: target },
    ];
    const original = structuredClone(keys);
    const frames = simulate(joints, keys, [0], 30, settings);
    expect(frames[0]).toEqual(rest);
    expect(frames[12]).toEqual(target);
    expect(frames[30]).not.toEqual(target);
    expect(keys).toEqual(original);
  });
  it('predicts a physical center of mass trajectory for an airborne interval', () => {
    const moved: Vec3[] = rest.map(([x, y, z]) => [x + 2, y, z]);
    const frames = simulate(joints, [{ frame: 30, positions: moved }], [], 30, settings);
    expect(frames[15][0][0]).toBeCloseTo(1, 5);
    expect(frames[15][0][1]).toBeCloseTo(1 + 9.81 / 8, 5);
  });
  it('keeps free joints above the floor and lands under gravity', () => {
    const frames = simulate(joints, [], [], 90, settings);
    for (const pose of frames) for (const p of pose) expect(p[1]).toBeGreaterThanOrEqual(0);
    expect(frames[90][2][1]).toBeCloseTo(0, 5);
  });
  it('applies free fall independently of frame rate and relative damping', () => {
    for (const fps of [24, 30, 60]) {
      const frames = simulate(joints, [], [], fps / 2, {
        ...settings,
        ground: -1,
        fps,
        damping: 1,
      });
      expect(frames[fps / 2][0][1]).toBeCloseTo(1 - 9.81 / 8, 5);
    }
  });
  it('respects a moving pin and keeps following through after authored motion', () => {
    const moved: Vec3[] = rest.map(([x, y, z]) => [x, y, z + 0.8]);
    const frames = simulate(joints, [{ frame: 15, positions: moved }], [0], 35, {
      ...settings,
      gravity: 0,
    });
    expect(frames[7][0][2]).toBeGreaterThan(0);
    expect(frames[7][2][2]).toBeLessThan(frames[7][0][2]);
    expect(frames[19][2][2]).toBeGreaterThan(0.81);
    expect(Math.abs(frames[35][2][2] - 0.8)).toBeLessThan(0.01);
    expect(frames[25][0][2]).toBe(0.8);
  });
  it('setting strength to zero bypasses physics', () => {
    const frames = simulate(joints, [], [], 6, { ...settings, strength: 0 });
    for (const pose of frames) expect(pose).toEqual(rest);
  });
});

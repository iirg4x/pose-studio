import { describe, expect, it } from 'vitest';
import { learnPoses } from '../src/rig/poseLearning';
import { samplePose, solvePose } from '../src/rig/physics';
import type { Joint, PoseKey, Vec3 } from '../src/rig/types';

const rest: Vec3[] = [
  [0, 1, 0],
  [-1, 1, 0],
  [1, 1, 0],
  [-2, 1, 0],
  [2, 1, 0],
];
const joints: Joint[] = rest.map((position, i) => ({
  name: String(i),
  parent: [-1, 0, 0, 1, 2][i],
  position,
}));
const target: Vec3 = [-1, 2, 0];
function gesture(direction: number): PoseKey[] {
  return [
    { frame: 0, positions: rest },
    { frame: 10, positions: [rest[0], rest[1], rest[2], target, [1, 1 + direction, 0]] },
  ];
}
function checkLinks(points: Vec3[]) {
  for (const [i, { parent }] of joints.entries()) {
    if (parent < 0) continue;
    expect(Math.hypot(...points[i].map((x, k) => x - points[parent][k]))).toBeCloseTo(1, 4);
  }
}

describe('Example-driven posing', () => {
  it('requires two different valid poses at different times', () => {
    expect(learnPoses(joints, [])).toBeNull();
    expect(
      learnPoses(joints, [
        { frame: 0, positions: rest },
        { frame: 20, positions: rest },
      ]),
    ).toBeNull();
    expect(
      learnPoses(joints, [
        { frame: 0, positions: rest },
        { frame: 10, positions: [] },
      ]),
    ).toBeNull();
    const [a, b] = gesture(1);
    expect(learnPoses(joints, [a, { ...b, frame: 0 }])).toBeNull();
    expect(learnPoses(joints, [b, a, b])?.sampleCount).toBe(2);
  });
  it('learns opposite responses to the exact same handle from different examples', () => {
    const up = learnPoses(joints, gesture(1))!.pose(rest, 3, target, [0], 1);
    const down = learnPoses(joints, gesture(-1))!.pose(rest, 3, target, [0], 1);
    expect(up[4][1]).toBeGreaterThan(1.9);
    expect(down[4][1]).toBeLessThan(0.1);
    for (const result of [up, down]) {
      expect(result[0]).toEqual(rest[0]);
      expect(result[3][1]).toBeCloseTo(2, 4);
      checkLinks(result);
    }
  });
  it('blends learned motion with IK and respects planted handles', () => {
    const model = learnPoses(joints, gesture(1))!;
    expect(model.pose(rest, 3, target, [0], 0)).toEqual(solvePose(joints, rest, 3, target, [0]));
    const partial = model.pose(rest, 3, target, [0], 0.5);
    expect(partial[4][1]).toBeGreaterThan(1.2);
    expect(partial[4][1]).toBeLessThan(1.9);
    const planted = model.pose(rest, 3, target, [0, 4], 1);
    expect(planted[4]).toEqual(rest[4]);
    checkLinks(planted);
  });
  it('separates moving the entire model from moving a control relative to the root', () => {
    const keys = gesture(1);
    keys[1].positions = keys[1].positions.map(([x, y, z]) => [x + 100, y, z]);
    const model = learnPoses(joints, keys)!;
    const out = model.pose(rest, 3, target, [0], 1);
    expect(out[4][1]).toBeGreaterThan(1.9);
    expect(out[0]).toEqual(rest[0]);
    checkLinks(out);
  });
  it('falls back to ordinary IK on an axis absent from the examples', () => {
    const model = learnPoses(joints, gesture(1))!;
    const depth: Vec3 = [-2, 1, 0.3];
    expect(model.pose(rest, 3, depth, [0], 1)).toEqual(solvePose(joints, rest, 3, depth, [0]));
  });
});

describe('Learned temporal suggestions', () => {
  function history(direction: number) {
    const [neutral, raised] = gesture(direction);
    return [
      { ...raised, frame: 0 },
      { ...neutral, frame: 10 },
      { ...neutral, frame: 20 },
    ];
  }
  it('uses surrounding examples even when the adjacent endpoints and rig are identical', () => {
    const a = history(1),
      b = history(-1);
    expect(samplePose(joints, a, 15)).toEqual(samplePose(joints, b, 15));
    const up = learnPoses(joints, a)!.predict(15, [0], 1);
    const down = learnPoses(joints, b)!.predict(15, [0], 1);
    expect(Math.abs(up[4][1] - down[4][1])).toBeGreaterThan(0.02);
    checkLinks(up);
    checkLinks(down);
  });
  it('preserves exact authored frames, pins and inputs', () => {
    const keys = history(1),
      before = structuredClone(keys);
    const model = learnPoses(joints, keys)!;
    for (const key of keys) expect(model.predict(key.frame, [0], 1)).toEqual(key.positions);
    expect(model.predict(15, [0, 4], 1)[4]).toEqual(rest[4]);
    expect(model.predict(15, [], 0)).toEqual(samplePose(joints, keys, 15));
    expect(keys).toEqual(before);
  });
  it('continues past the last pose with a finite horizon', () => {
    const keys = gesture(1);
    const model = learnPoses(joints, keys)!;
    const future = model.predict(13, [0], 1);
    expect(future[4][0]).toBeLessThan(keys[1].positions[4][0]);
    checkLinks(future);
    expect(model.predict(1000, [0], 1)).toEqual(model.predict(2000, [0], 1));
  });
  it('allows a body to move around a single planted tip', () => {
    const result = learnPoses(joints, history(1))!.predict(15, [4], 1);
    expect(result[4]).toEqual(rest[4]);
    expect(result[0]).not.toEqual(rest[0]);
    checkLinks(result);
  });
  it('supports a full 601-frame, 128-joint take', () => {
    const chain: Joint[] = Array.from({ length: 128 }, (_, i) => ({
      name: String(i),
      parent: i - 1,
      position: [i / 127, 1, 0],
    }));
    const keys: PoseKey[] = Array.from({ length: 601 }, (_, frame) => ({
      frame,
      positions: chain.map(
        ({ position: [x] }) =>
          [x * Math.cos(frame * 0.01), 1 + x * Math.sin(frame * 0.01), 0] as Vec3,
      ),
    }));
    const model = learnPoses(chain, keys)!;
    expect(model.sampleCount).toBe(keys.length);
    const drag = model.pose(keys[0].positions, 127, [0, 2, 0], [0], 1);
    const next = model.predict(605, [0], 1);
    for (const result of [drag, next]) {
      expect(result).toHaveLength(128);
      expect(result.flat().every(Number.isFinite)).toBe(true);
    }
  });
});

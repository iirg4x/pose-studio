import { describe, expect, it } from 'vitest';
import type { WeightResult } from '../src/rig/types';
import { applyPaint, paintWeights } from '../src/rig/weightPaint';

function bind(count: number, weights = [1, 0, 0, 0]): WeightResult {
  const indices = new Uint16Array(count * 4);
  const values = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    indices.set([0, 1, 2, 3], 4 * i);
    values.set(weights, 4 * i);
  }
  return { indices, weights: values, fallbackVertices: 2, occupiedVoxels: 42 };
}

const face = new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0]);
const tris = new Uint32Array([0, 1, 2]);
const strength = (result: WeightResult, v: number, joint: number) => {
  let sum = 0;
  for (let i = v * 4; i < v * 4 + 4; i++) if (result.indices[i] === joint) sum += result.weights[i];
  return sum;
};

describe('surface weight painting', () => {
  it('applies one smooth dab per vertex even with repeated samples, preserving the bind', () => {
    const base = bind(3);
    const patches = paintWeights(face, tris, base, [], 1, [0, 0, 0], 2, 0.8);
    expect(patches.length).toBe(2);
    const painted = applyPaint(base, patches);
    expect(strength(painted, 0, 1)).toBeCloseTo(0.8);
    expect(strength(painted, 1, 1)).toBeCloseTo(0.4);
    expect(strength(painted, 2, 1)).toBe(0);
    expect(painted.fallbackVertices).toBe(base.fallbackVertices);
    expect(painted.occupiedVoxels).toBe(base.occupiedVoxels);
    expect(base).toEqual(bind(3));
    expect(applyPaint(base, [])).toBe(base);
  });
  it('follows edges around a fold without jumping across the gap or touching another shell', () => {
    const points = new Float32Array([...face, 0, 0, 0.01, 0, 0, 0.02, 1, 0, 0.02, 0, 2, 0.02]);
    const triangles = new Uint32Array([0, 1, 2, 2, 1, 3, 4, 5, 6]);
    const base = bind(7);
    const local = paintWeights(points, triangles, base, [], 1, [0], 1.5, 1);
    expect(local.map((p) => p[0])).toEqual([0, 1]);
    const wider = paintWeights(points, triangles, base, [], 1, [0], 4, 1);
    expect(strength(applyPaint(base, wider), 3, 1)).toBeCloseTo(0.5, 3);
    expect(wider.every((p) => p[0] < 4)).toBe(true);
  });
  it('crosses split OBJ and UV edges but ignores an isolated coincident corner', () => {
    const points = new Float32Array([
      ...face,
      0,
      2,
      0,
      1,
      0,
      0,
      1,
      2,
      0,
      0,
      2,
      0,
      1,
      3,
      0,
      0,
      3,
      0,
    ]);
    const triangles = new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    const base = bind(9);
    const patches = paintWeights(points, triangles, base, [], 1, [2], 2, 1);
    const result = applyPaint(base, patches);
    expect(strength(result, 2, 1)).toBe(1);
    expect(strength(result, 3, 1)).toBe(1);
    expect(strength(result, 5, 1)).toBeCloseTo(0.5);
    expect(strength(result, 6, 1)).toBe(0);
  });
  it('uses the nearest stroke sample across all seeds, regardless of order', () => {
    const base = bind(3);
    for (const seeds of [
      [0, 1],
      [1, 0],
    ]) {
      const patches = paintWeights(face, tris, base, [], 2, seeds, 4, 0.6);
      const result = applyPaint(base, patches);
      expect(strength(result, 0, 2)).toBeCloseTo(0.6);
      expect(strength(result, 1, 2)).toBeCloseTo(0.6);
      expect(strength(result, 2, 2)).toBeCloseTo(0.3);
    }
  });
  it('reserves a slot for a new joint while preserving the strongest three in proportion', () => {
    const base = bind(3, [0.4, 0.3, 0.2, 0.1]);
    const patches = paintWeights(face, tris, base, [], 4, [0], 0.1, 0.05);
    const result = applyPaint(base, patches);
    expect(strength(result, 0, 4)).toBeCloseTo(0.05);
    expect(strength(result, 0, 3)).toBe(0);
    expect(strength(result, 0, 0)).toBeCloseTo((0.95 * 4) / 9);
    expect(strength(result, 0, 1)).toBeCloseTo((0.95 * 3) / 9);
    expect(strength(result, 0, 2)).toBeCloseTo((0.95 * 2) / 9);
  });
  it('merges successive strokes, restores the original mix on erase and preserves undo snapshots', () => {
    const base = bind(3, [0.75, 0.25, 0, 0]);
    const first = paintWeights(face, tris, base, [], 2, [0, 1], 0.1, 0.6);
    const second = paintWeights(face, tris, base, first, 2, [1], 0.1, 0.6);
    const erased = paintWeights(face, tris, base, second, 2, [1], 0.1, -1);
    expect(second.length).toBe(2);
    expect(strength(applyPaint(base, first), 1, 2)).toBeCloseTo(0.6);
    expect(strength(applyPaint(base, second), 1, 2)).toBe(1);
    expect(erased).toEqual([first[0]]);
    expect(applyPaint(base, erased).weights.slice(4, 8)).toEqual(base.weights.slice(4, 8));
    expect(paintWeights(face, tris, base, erased, 2, [1], 0.1, -1)).toBe(erased);
  });
  it('removes Float32 residue and redistributes weight after erasing a partial influence', () => {
    const base = bind(3, [0.4, 0.3, 0.2, 0.1]);
    const patches = paintWeights(face, tris, base, [], 0, [0], 0.5, -0.4);
    const result = applyPaint(base, patches);
    expect(strength(result, 0, 0)).toBe(0);
    expect(strength(result, 0, 1)).toBeCloseTo(0.5);
    expect(strength(result, 0, 2)).toBeCloseTo(1 / 3);
    expect(strength(result, 0, 3)).toBeCloseTo(1 / 6);
  });
  it('never leaves a rigidly bound vertex without an influence', () => {
    for (const id of [0, 1]) {
      const base = bind(3, id ? [0, 1, 0, 0] : [1, 0, 0, 0]);
      const patches = paintWeights(face, tris, base, [], id, [0], 1, -1);
      const painted = applyPaint(base, patches);
      expect(strength(painted, 0, id)).toBe(0);
      expect(strength(painted, 0, 1 - id)).toBe(1);
    }
  });
  it('leaves the previous edit intact on empty, zero-size and no-op strokes', () => {
    const base = bind(3);
    const previous = paintWeights(face, tris, base, [], 1, [0], 1, 0.5);
    expect(paintWeights(face, tris, base, previous, 1, [0], 0, 1)).toBe(previous);
    expect(paintWeights(face, tris, base, previous, 1, [0], 1, 0)).toBe(previous);
    expect(paintWeights(face, tris, base, previous, 1, [-1, 9], 1, 1)).toBe(previous);
    expect(paintWeights(face, tris, base, previous, 1, [], 1, 1)).toBe(previous);
  });
});

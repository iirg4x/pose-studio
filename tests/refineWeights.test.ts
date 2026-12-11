import { CylinderGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { refineWeights } from '../src/rig/refineWeights';
import { voxelWeights } from '../src/rig/voxelWeights';
import type { Joint, WeightResult } from '../src/rig/types';

const chain: Joint[] = [
  { name: 'base', parent: -1, position: [0, -1, 0] },
  { name: 'pivot', parent: 0, position: [0, 0, 0] },
  { name: 'tip', parent: 1, position: [0, 1, 0] },
];

function blend(...values: number[]): WeightResult {
  return {
    indices: new Uint16Array(values.flatMap(() => [0, 1, 0, 0])),
    weights: new Float32Array(values.flatMap((v) => [v, 1 - v, 0, 0])),
    fallbackVertices: values.length,
    occupiedVoxels: 240,
  };
}

function weight(field: WeightResult, v: number, joint = 0) {
  let w = 0;
  for (let k = v * 4; k < v * 4 + 4; k++) if (field.indices[k] === joint) w += field.weights[k];
  return w;
}

describe('mesh-space skin refinement', () => {
  it('reduces angular artifacts and error versus the exact bone falloff on a cylinder', () => {
    const radius = 0.24,
      sides = 48,
      rows = 32;
    const geo = new CylinderGeometry(radius, radius, 2, sides, rows);
    const p = new Float32Array(geo.getAttribute('position').array);
    const t = new Uint32Array(geo.index!.array);
    const raw = voxelWeights(p, t, chain, 32);
    const refined = refineWeights(p, t, chain, raw);
    // In a convex cylinder, the geodesic to each bone is a straight line.
    // The exact inverse-fourth falloff is constant around each ring.
    function error(result: WeightResult) {
      let squared = 0,
        angular = 0;
      for (let row = 0; row <= rows; row++) {
        const ring = row * (sides + 1),
          y = p[ring * 3 + 1];
        const lower = (radius ** 2 + Math.max(0, y) ** 2) ** 2,
          upper = (radius ** 2 + Math.min(0, y) ** 2) ** 2;
        const expected = upper / (upper + lower);
        let mean = 0;
        for (let i = 0; i < sides; i++) mean += weight(result, ring + i) / sides;
        for (let i = 0; i < sides; i++) {
          const actual = weight(result, ring + i);
          squared += (actual - expected) ** 2;
          angular += (actual - mean) ** 2;
        }
      }
      return {
        rms: Math.sqrt(squared / (sides * (rows + 1))),
        angular: Math.sqrt(angular / (sides * (rows + 1))),
      };
    }
    const before = error(raw),
      after = error(refined);
    expect(raw.fallbackVertices).toBe(0);
    expect(after.rms).toBeLessThan(before.rms * 0.98);
    expect(after.angular).toBeLessThan(before.angular * 0.85);
  });

  it('uses edge lengths on an unseeded strip and preserves rigid anchors and diagnostics', () => {
    const p = new Float32Array([0, 0, 0, 0.1, 0, 0, 1, 0, 0, 0, 1, 0, 0.1, 1, 0, 1, 1, 0]);
    const t = new Uint32Array([0, 1, 3, 3, 1, 4, 1, 2, 4, 4, 2, 5]);
    const raw = blend(0.99, 0.5, 0, 0.99, 0.5, 0);
    const refined = refineWeights(p, t, chain, raw);
    expect(weight(raw, 1)).toBe(0.5);
    expect(weight(refined, 0)).toBe(weight(raw, 0));
    expect(weight(refined, 2)).toBe(0);
    expect(weight(refined, 1)).toBeGreaterThan(0.75);
    expect(weight(refined, 1)).toBeCloseTo(weight(refined, 4));
    expect(refined.fallbackVertices).toBe(6);
    expect(refined.occupiedVoxels).toBe(240);
  });

  it('stitches normal or UV splits only across matched edges', () => {
    const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, -0, 0, 1, 1, 0]);
    const t = new Uint32Array([0, 1, 2, 3, 4, 5]);
    const refined = refineWeights(p, t, chain, blend(1, 0.7, 0.7, 0.3, 0.3, 0));
    expect(weight(refined, 1)).toBeCloseTo(0.5);
    expect(weight(refined, 1)).toBe(weight(refined, 4));
    expect(weight(refined, 2)).toBe(weight(refined, 3));
  });

  it('does not diffuse across a point of contact or a microscopic gap', () => {
    const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1e-8, 0, 1, 1e-8]);
    const t = new Uint32Array([0, 1, 2, 3, 5, 4]);
    const raw = blend(0.62, 0.62, 0.62, 0.25, 0.25, 0.25);
    const refined = refineWeights(p, t, chain, raw);
    for (let i = 0; i < 6; i++) expect(weight(refined, i)).toBeCloseTo(weight(raw, i), 6);
  });

  it('recovers unweighted vertices and isolated degeneracies without non-finite weights', () => {
    const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0.9, 0]);
    const t = new Uint32Array([0, 1, 2, 3, 3, 3]);
    const raw = blend(NaN, 1, 1, NaN);
    raw.indices[0] = 65535;
    const result = refineWeights(p, t, chain, raw);
    expect(weight(result, 0)).toBe(1);
    expect(weight(result, 3, 1)).toBe(1);
    expect(result.weights.every(Number.isFinite)).toBe(true);
    expect(() => refineWeights(p, new Uint32Array([0, 1, 7]), chain, raw)).toThrow(/face/);
  });

  it('retains four sorted, normalized influences at a six-way branch', () => {
    const p = [0, 0, 0],
      t: number[] = [];
    const joints: Joint[] = [];
    const raw = blend(0.5, 1, 1, 1, 1, 1, 1);
    for (let i = 0; i < 6; i++) {
      const angle = (i * Math.PI) / 3;
      const position: [number, number, number] = [Math.cos(angle), Math.sin(angle), 0];
      p.push(...position);
      t.push(0, i + 1, 1 + ((i + 1) % 6));
      joints.push({ name: 'joint', parent: -1, position });
      raw.indices[(i + 1) * 4] = i;
    }
    const result = refineWeights(new Float32Array(p), new Uint32Array(t), joints, raw);
    expect(new Set(result.indices.slice(0, 4)).size).toBe(4);
    for (let k = 0; k < result.weights.length; k += 4) {
      const w = result.weights.slice(k, k + 4);
      expect(w.reduce((sum, v) => sum + v, 0)).toBeCloseTo(1, 6);
      expect(w.every((v, i) => v >= 0 && (i === 0 || v <= w[i - 1]))).toBe(true);
    }
  });
});

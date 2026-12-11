import { describe, it, expect } from 'vitest';
import { BoxGeometry } from 'three';
import { voxelize, voxelWeights } from '../src/rig/voxelWeights';
import type { Joint, Vec3 } from '../src/rig/types';

function box(width = 1, height = 1, depth = 1, segments = 1) {
  const geometry = new BoxGeometry(width, height, depth, segments, segments, segments);
  return {
    positions: new Float32Array(geometry.getAttribute('position').array),
    triangles: new Uint32Array(geometry.index!.array),
  };
}
function joint(parent: number, ...position: Vec3): Joint {
  return { name: 'joint', parent, position };
}
const chain = [joint(-1, -1, 0, 0), joint(0, 0, 0, 0), joint(1, 1, 0, 0)];
function plates(secondZ: number) {
  const positions = new Float32Array(
    [0, secondZ].flatMap((z) => [-1, -1, z, 1, -1, z, 1, 1, z, -1, 1, z]),
  );
  const triangles = new Uint32Array([0, 1, 2, 2, 3, 0, 4, 5, 6, 6, 7, 4]);
  return { positions, triangles };
}

describe('voxel skin binding', () => {
  it('fills the closed interior and preserves an exterior border', () => {
    const { positions, triangles } = box();
    const { cells, nx, ny, nz } = voxelize(positions, triangles, 24);
    expect([nx, ny, nz]).toEqual([26, 26, 26]);
    expect(cells.reduce((n, v) => n + v, 0)).toBe(24 ** 3);
    expect(cells[0]).toBe(0);
    expect(cells[13 * (1 + nx + nx * ny)]).toBe(1);
  });
  it('binds to parent bones, blending across pivots and leaving terminal handles free', () => {
    const { positions, triangles } = box(2, 0.3, 0.3, 4);
    const result = voxelWeights(positions, triangles, chain, 48);
    expect(result.fallbackVertices).toBe(0);
    for (let i = 0; i < positions.length / 3; i++) {
      const x = positions[i * 3];
      if (x !== 0) {
        expect(result.indices[i * 4]).toBe(x < 0 ? 0 : 1);
        expect(result.weights[i * 4]).toBeGreaterThan(0.9);
      } else {
        expect(result.weights[i * 4]).toBeCloseTo(0.5, 2);
      }
      expect(result.weights[i * 4] + result.weights[i * 4 + 1]).toBeCloseTo(1);
    }
  });
  it('preserves reflection symmetry around a bone exactly on grid planes', () => {
    const { positions, triangles } = box(2, 0.8, 0.8, 8);
    const { weights } = voxelWeights(positions, triangles, chain, 32);
    const corners: number[] = [];
    for (let i = 0; i < positions.length; i += 3)
      if (
        positions[i] === -0.25 &&
        Math.abs(positions[i + 1]) > 0.39 &&
        Math.abs(positions[i + 2]) > 0.39
      )
        corners.push(weights[(i / 3) * 4]);
    expect(corners.length).toBeGreaterThanOrEqual(4);
    expect(new Set(corners).size).toBe(1);
  });
  it('does not shortcut through a narrow air gap, even for open surfaces', () => {
    const { positions, triangles } = plates(0.125);
    const result = voxelWeights(
      positions,
      triangles,
      [
        joint(-1, -1, 0, 0),
        joint(0, -0.75, 0, 0),
        joint(-1, 1, 0, 0.125),
        joint(2, 0.75, 0, 0.125),
      ],
      64,
    );
    expect(result.fallbackVertices).toBe(0);
    for (let i = 0; i < 8; i++) {
      expect(result.indices[i * 4]).toBe(i < 4 ? 0 : 2);
      expect(result.weights[i * 4]).toBe(1);
    }
  });
  it('reports only unseeded components and normalizes their fallback weights', () => {
    const { positions, triangles } = plates(0.5);
    const result = voxelWeights(positions, triangles, chain, 32);
    expect(result.fallbackVertices).toBe(4);
    expect(result.indices[5 * 4]).toBe(1);
    expect(result.indices[4 * 4]).toBe(0);
    for (let i = 0; i < 8; i++)
      expect(result.weights[i * 4] + result.weights[i * 4 + 1]).toBeCloseTo(1);
  });
  it('retains the nearest four distinct influences, sorted and normalized', () => {
    const { positions, triangles } = box();
    const joints = [
      joint(-1, -0.5, 0, 0),
      joint(0, -0.3, 0, 0),
      joint(1, -0.1, 0, 0),
      joint(2, 0.1, 0, 0),
      joint(3, 0.3, 0, 0),
      joint(4, 0.5, 0, 0),
    ];
    const { indices, weights } = voxelWeights(positions, triangles, joints, 20);
    for (let i = 0; i < indices.length; i += 4) {
      expect(new Set(indices.slice(i, i + 4)).size).toBe(4);
      expect(weights[i + 3]).toBeGreaterThan(0);
      expect(weights.slice(i, i + 4).reduce((n, v) => n + v, 0)).toBeCloseTo(1, 6);
      for (let k = i + 1; k < i + 4; k++) expect(weights[k]).toBeLessThanOrEqual(weights[k - 1]);
    }
  });
  it('is scale independent and supports degenerate bone lengths', () => {
    const { positions, triangles } = box(2, 0.25, 0.25, 3);
    const original = voxelWeights(positions, triangles, chain, 24);
    const scaled = voxelWeights(
      positions.map((v) => v * 1024),
      triangles,
      [joint(-1, -1024, 0, 0), joint(0, 0, 0, 0), joint(1, 1024, 0, 0)],
      24,
    );
    expect(original.weights).toEqual(scaled.weights);
    expect(original.indices).toEqual(scaled.indices);
    const point = voxelWeights(positions, triangles, [joint(-1, 0, 0, 0), joint(0, 0, 0, 0)], 24);
    expect(point.weights.every((v, i) => v === Number(i % 4 === 0))).toBe(true);
  });
  it('rejects invalid triangles, cycles and non-finite inputs', () => {
    const { positions, triangles } = box();
    expect(() => voxelize(positions, new Uint32Array([0, 1, 999]), 16)).toThrow(/missing/);
    expect(() =>
      voxelWeights(positions, triangles, [joint(1, 0, 0, 0), joint(0, 0, 0, 0)], 16),
    ).toThrow(/hierarchy/);
    expect(() => voxelWeights(positions, triangles, [joint(-1, 0, NaN, 0)], 16)).toThrow(/joint/);
    positions[0] = NaN;
    expect(() => voxelize(positions, triangles, 16)).toThrow(/vertex/);
  });
});

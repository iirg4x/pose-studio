import { describe, expect, it } from 'vitest';
import { createTriangleContacts } from '../src/rig/triangleContacts';

const face = new Uint32Array([0, 1, 2]);
const pair = new Uint32Array([0, 1, 2, 3, 4, 5]);
const floor = new Float32Array([-2, 0, -2, 0, 0, 2, 2, 0, -2]);
const blade = new Float32Array([-0.25, -0.2, 0, 0.25, 0.6, 0, -0.25, 0.6, 0]);
const lifted = blade.map((v, i) => (i % 3 === 1 ? v + 1 : v));

describe('Triangle mesh contacts', () => {
  it('refits deformed geometry, returning one self contact with a separating correction', () => {
    const points = new Float32Array([...floor, ...lifted]);
    const query = createTriangleContacts(points, pair);
    points.set(blade, 9);
    expect(query(points, false)).toEqual([]);
    const hits = query(points, true);
    expect(hits).toHaveLength(1);
    const { a, b, normal, depth, external } = hits[0];
    expect([a, b].sort()).toEqual([0, 1]);
    expect(external).toBe(false);
    expect(normal[1]).toBe(a === 1 ? 1 : -1);
    expect(depth).toBeCloseTo(0.2);
    for (let i = 0; i < 9; i++) points[9 * a + i] += normal[i % 3] * (depth + 0.001);
    expect(query(points, true)).toEqual([]);
  });

  it('masks embedded details at rest but allows inspecting their intersections', () => {
    const points = new Float32Array([...floor, ...blade]);
    expect(createTriangleContacts(points, pair)(points, true)).toEqual([]);
    expect(createTriangleContacts(points, pair, undefined, false)(points, true)).toHaveLength(1);
  });

  it('excludes shared vertices and welded seams even when deformed apart', () => {
    const rest = new Float32Array([...floor, ...floor.slice(0, 3), ...blade.slice(3)]);
    const deformed = new Float32Array([...floor, ...blade]);
    const shared = new Uint32Array([0, 1, 2, 0, 4, 5]);
    expect(createTriangleContacts(rest, shared, undefined, false)(rest, true)).toEqual([]);
    expect(createTriangleContacts(rest, pair, undefined, false)(deformed, true)).toEqual([]);
  });

  it('uses the obstacle normal for scene contacts regardless of winding', () => {
    for (const triangles of [face, new Uint32Array([0, 2, 1])]) {
      const query = createTriangleContacts(lifted, face, { positions: floor, triangles });
      expect(query(lifted, false)).toEqual([]);
      const hits = query(blade, false);
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ a: 0, b: 0, external: true });
      expect(hits[0].normal[1]).toBe(1);
      expect(hits[0].depth).toBeCloseTo(0.2);
      const below = blade.map((v, i) => (i % 3 === 1 ? -v : v));
      expect(query(below, true)[0].normal[1]).toBe(-1);
      below[1] = 0;
      expect(query(below, false)[0].normal[1]).toBe(-1);
      expect(hits[0].normal[1]).toBe(1);
    }
  });

  it('rejects overlapping boxes whose faces miss, including coplanar and collapsed faces', () => {
    const wall = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
    const query = createTriangleContacts(blade, face, { positions: wall, triangles: face });
    expect(query(new Float32Array([1.5, 1.5, -1, 1.5, 1.5, 1, 2, 2, 0]), false)).toEqual([]);
    expect(query(new Float32Array([1.5, 1.5, 0, 2, 1.5, 0, 1.5, 2, 0]), false)).toEqual([]);
    expect(query(new Float32Array(9), false)).toEqual([]);
    const inside = new Float32Array([0.2, 0.2, 0, 0.3, 0.2, 0, 0.2, 0.3, 0]);
    expect(query(inside, false)).toHaveLength(1);
  });

  it('preserves source face indices in uneven trees and prioritizes scene contacts', () => {
    const points = new Float32Array(11 * 9);
    for (let i = 0; i < 11; i++)
      points.set(
        lifted.map((v, k) => (k % 3 === 0 ? v + 11 - i : v)),
        9 * i,
      );
    const triangles = Uint32Array.from({ length: 33 }, (_, i) => i);
    const query = createTriangleContacts(points, triangles, { positions: floor, triangles: face });
    points.set(floor, 9 * 2);
    points.set(blade, 9 * 8);
    const hits = query(points, true);
    expect(hits).toHaveLength(3);
    expect(
      hits
        .filter((h) => h.external)
        .map((h) => h.a)
        .sort(),
    ).toEqual([2, 8]);
    expect(hits[2].external).toBe(false);
    expect([hits[2].a, hits[2].b].sort()).toEqual([2, 8]);
  });

  it('caps contact output and handles empty geometry', () => {
    const many = Uint32Array.from({ length: 603 * 3 }, (_, i) => i % 3);
    const query = createTriangleContacts(blade, many, { positions: floor, triangles: face });
    const hits = query(blade, true);
    expect(hits).toHaveLength(512);
    expect(new Set(hits.map((h) => h.a)).size).toBe(512);
    expect(createTriangleContacts(blade, new Uint32Array())(blade, true)).toEqual([]);
  });

  it('rejects invalid topology and a mismatched deformation', () => {
    expect(() => createTriangleContacts(blade, new Uint32Array([0, 1, 3]))).toThrow(/triangle/);
    expect(() => createTriangleContacts(blade, face)(new Float32Array(3), true)).toThrow(/vertex/);
  });
});

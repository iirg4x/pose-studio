import { it, expect } from 'vitest';
import { solveContacts } from '../src/rig/meshContacts';
import { createDeformer } from '../src/rig/surfaceContacts';
import type { Joint, Vec3, WeightResult } from '../src/rig/types';

function binding(...owners: number[]): WeightResult {
  return {
    weights: Float32Array.from(owners.flatMap(() => [1, 0, 0, 0])),
    indices: Uint16Array.from(owners.flatMap((owner) => [owner, 0, 0, 0])),
    fallbackVertices: 0,
    occupiedVoxels: 0,
  };
}
const rod: Joint[] = [
  { name: 'Pivot', parent: -1, position: [0, 0.4, 0] },
  { name: 'Tip', parent: 0, position: [1, 0.4, 0] },
];
const rest = rod.map((j) => j.position);
const plane = {
  positions: new Float32Array([-6, 0, -6, 0, 0, 6, 6, 0, -6]),
  triangles: new Uint32Array([0, 1, 2]),
};
const tip = new Float32Array([0.9, -0.15, 0, 1.1, 0.4, 0, 0.95, 0.25, 0.25]);
const rigid = binding(0, 0, 0);
const face = plane.triangles;

it('checks the floor on every sample and leaves source keys untouched', () => {
  const raised: Vec3[] = [
    [0, 1, 0],
    [1, 1, 0],
  ];
  const frames = [rest, raised, rest];
  const original = structuredClone(frames);
  const result = solveContacts(rod, frames, [], 0, rigid, tip, face, false);
  expect(result.corrected).toBe(2);
  expect(result.unresolved).toBe(0);
  expect(result.frames[0]).toEqual(result.frames[2]);
  expect(result.frames[1]).toEqual(raised);
  expect(frames).toEqual(original);
});

it('resolves a static contact with a pinned root and preserves bone length', () => {
  const result = solveContacts(rod, [rest], [0], -1, rigid, tip, face, false, plane);
  expect(result.corrected).toBe(1);
  expect(result.unresolved).toBe(0);
  const [a, b] = result.frames[0];
  expect(a).toEqual(rest[0]);
  expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])).toBeCloseTo(1, 6);
  expect(createDeformer(rod, tip, rigid)(result.frames[0])[1]).toBeGreaterThan(0);
});

it('uses one translation for a free body contacting a dense patch', () => {
  const collider = { ...plane, triangles: new Uint32Array(Array(20).fill([0, 1, 2]).flat()) };
  const { frames, unresolved } = solveContacts(
    rod,
    [rest],
    [],
    -1,
    rigid,
    tip,
    face,
    false,
    collider,
  );
  expect(unresolved).toBe(0);
  expect(frames[0][0][1]).toBeCloseTo(0.55, 4);
  expect(frames[0][1][1]).toEqual(frames[0][0][1]);
});

it('retains impossible pins and counts a frame only once across contacts', () => {
  const result = solveContacts(rod, [rest], [0, 1], 0, rigid, tip, face, false, plane);
  expect(result).toEqual({ frames: [rest], corrected: 0, unresolved: 1 });
});

it('moves the free tip out of a self-intersection without shifting the anchored face', () => {
  const joints: Joint[] = [
    { name: 'Root', parent: -1, position: [0, 0, 0] },
    { name: 'Elbow', parent: 0, position: [1, 0, 0] },
    { name: 'Tip', parent: 1, position: [1, 1, 0] },
  ];
  const folded: Vec3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [2, 0, 0],
  ];
  const positions = new Float32Array([
    ...plane.positions,
    1.1,
    1,
    -0.2,
    0.85,
    1,
    -0.2,
    0.85,
    1,
    0.2,
  ]);
  const triangles = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const weights = binding(0, 0, 0, 1, 1, 1);
  const off = solveContacts(joints, [folded], [0, 1], -1, weights, positions, triangles, false);
  expect(off.corrected).toBe(0);
  const on = solveContacts(joints, [folded], [0, 1], -1, weights, positions, triangles, true);
  expect(on.corrected).toBe(1);
  expect(on.unresolved).toBe(0);
  expect(on.frames[0].slice(0, 2)).toEqual(folded.slice(0, 2));
  expect(createDeformer(joints, positions, weights)(on.frames[0])[10]).toBeGreaterThan(0);
});

it('keeps consecutive contacts on the approach side when a triangle centroid crosses a wall', () => {
  const lower: Vec3[] = [
    [0, 0.18, 0],
    [1, 0.18, 0],
  ];
  const result = solveContacts(rod, [rest, lower, rest], [], -1, rigid, tip, face, false, plane);
  expect(result.corrected).toBe(3);
  expect(result.unresolved).toBe(0);
  for (const pose of result.frames) expect(pose[0][1]).toBeCloseTo(0.55, 4);
});

it('uses blended skin influence to choose the mobile branch on a pinned rig', () => {
  const joints: Joint[] = [
    ...rod,
    { name: 'Elbow', parent: 1, position: [2, 0.4, 0] },
    { name: 'Tip B', parent: 2, position: [3, 0.4, 0] },
  ];
  const weights = binding(0, 0, 0);
  for (let i = 0; i < 3; i++) {
    weights.indices.set([0, 1, 2, 3], i * 4);
    weights.weights.set([0.05, 0.05, 0.8, 0.1], i * 4);
  }
  const shifted = tip.map((x, i) => (i % 3 === 0 ? x + 2 : x));
  const original = joints.map((j) => j.position);
  const result = solveContacts(joints, [original], [0, 1, 2], -1, weights, shifted, face, false, {
    positions: plane.positions.map((x, i) => (i % 3 === 0 ? x + 2 : x)),
    triangles: face,
  });
  expect(result.frames[0].slice(0, 3)).toEqual(original.slice(0, 3));
  expect(result.corrected).toBe(1);
  expect(result.unresolved).toBe(0);
});

import { BufferAttribute, BufferGeometry, MeshStandardMaterial, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { createSkin, poseSkin } from '../src/rig/skin';
import { createDeformer, resolveFloor } from '../src/rig/surfaceContacts';
import type { Joint, Vec3, WeightResult } from '../src/rig/types';

function rigid(ids: number[]): WeightResult {
  return {
    weights: Float32Array.from(ids.flatMap(() => [1, 0, 0, 0])),
    indices: Uint16Array.from(ids.flatMap((id) => [id, 0, 0, 0])),
    fallbackVertices: 0,
    occupiedVoxels: 0,
  };
}
const rod: Joint[] = [
  { name: 'Root', parent: -1, position: [0, 0.2, 0] },
  { name: 'Tip', parent: 0, position: [1, 0.2, 0] },
];

it('matches every vertex of the rendered skin for blended weights and moving branches', () => {
  const joints: Joint[] = [
    ...rod,
    { name: 'Fin', parent: 0, position: [0, 0, 1] },
    { name: 'End', parent: 1, position: [1, 1, 0] },
  ];
  const binding = rigid([0, 1, 0]);
  binding.weights.set([0.2, 0.3, 0.4, 0.1], 8);
  binding.indices.set([0, 1, 2, 3], 8);
  const positions = new Float32Array([0.7, 0.3, 0.5, 1.2, 0.9, 0, 0.5, 0.7, -0.1]);
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
  const mesh = createSkin(
    {
      name: 'Test',
      geometry,
      positions,
      materials: [new MeshStandardMaterial()],
      triangles: new Uint32Array(),
    },
    joints,
    binding,
  );
  const deform = createDeformer(joints, positions, binding);
  const world = deform(joints.map((j) => j.position));
  expect(world).not.toBe(positions);
  const pose: Vec3[] = [
    [1, -1, 1],
    [2, -1, 1],
    [2, 0, 0],
    [2, 0, 1],
  ];
  poseSkin(mesh, joints, pose);
  expect(world).toBe(deform(pose));
  for (let i = 0; i < 3; i++) {
    const rendered = mesh.getVertexPosition(i, new Vector3());
    expect(rendered.distanceTo(new Vector3().fromArray(world, i * 3))).toBeLessThan(1e-6);
  }
});

it('finds a single submerged vertex in a dense mesh and translates every free joint equally', () => {
  const count = 12003;
  const binding = rigid(Array(count).fill(0));
  const positions = new Float32Array(3 * count).fill(1);
  positions[3 * 11989 + 1] = -0.5;
  const pose = rod.map((j) => j.position);
  const deform = createDeformer(rod, positions, binding);
  expect(resolveFloor(rod, pose, [], -1, binding, deform)).toEqual(pose);
  const raised = resolveFloor(rod, pose, [], 0.25, binding, deform);
  expect(raised).toEqual([
    [0, 0.95, 0],
    [1, 0.95, 0],
  ]);
  expect(deform(raised)[3 * 11989 + 1]).toBeCloseTo(0.25);
  expect(pose[0][1]).toBe(0.2);
});

it.each([0, 1])('rotates a penetrating segment around pinned endpoint %i', (pin) => {
  const binding = rigid([0, 0]);
  const positions = new Float32Array([pin ? 0 : 1, -0.35, 0, pin ? 1 : 0, 0.2, 0]);
  const pose = rod.map((j) => j.position);
  const deform = createDeformer(rod, positions, binding);
  const fixed = resolveFloor(rod, pose, [pin], 0, binding, deform);
  expect(fixed[pin]).toEqual(pose[pin]);
  expect(new Vector3(...fixed[0]).distanceTo(new Vector3(...fixed[1]))).toBeCloseTo(1, 7);
  expect(deform(fixed)[1]).toBeGreaterThanOrEqual(-1e-6);
});

it('bends a straight vertical segment and preserves the fixed point', () => {
  const joints: Joint[] = [
    { name: 'Upper', position: [0, 0.55, 0], parent: -1 },
    { name: 'Lower', position: [0, -0.45, 0], parent: 0 },
  ];
  const binding = rigid([0]);
  const deform = createDeformer(joints, new Float32Array([0, -0.5, 0]), binding);
  const pose = joints.map((j) => j.position);
  const solved = resolveFloor(joints, pose, [0], 0, binding, deform);
  expect(solved[0]).toEqual(pose[0]);
  expect(deform(solved)[1]).toBeGreaterThanOrEqual(-1e-6);
});

it('leaves impossible pins intact and still resolves an independently mobile segment', () => {
  const joints: Joint[] = [...rod, { name: 'End', position: [2, 0.2, 0], parent: 1 }];
  const binding = rigid([0, 1]);
  const deform = createDeformer(joints, new Float32Array([0, -0.8, 0, 2, -0.3, 0]), binding);
  const pose = joints.map((j) => j.position);
  expect(resolveFloor(joints, pose, [0, 1, 2], 0, binding, deform)).toEqual(pose);
  const solved = resolveFloor(joints, pose, [0, 1], 0, binding, deform);
  expect(solved.slice(0, 2)).toEqual(pose.slice(0, 2));
  expect(deform(solved)[4]).toBeGreaterThanOrEqual(-1e-6);
});

it('does not stretch an already taut chain to clear an impossible contact', () => {
  const joints: Joint[] = [...rod, { name: 'End', position: [2, 0.2, 0], parent: 1 }];
  const binding = rigid([0]);
  const deform = createDeformer(joints, new Float32Array([1, -0.3, 0]), binding);
  const pose = joints.map((j) => j.position);
  expect(resolveFloor(joints, pose, [0, 2], 0, binding, deform)).toEqual(pose);
});

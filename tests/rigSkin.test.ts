import { expect, it } from 'vitest';
import {
  AnimationMixer,
  BufferAttribute,
  BufferGeometry,
  LoopOnce,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { createSkin, makeClip, poseSkin } from '../src/rig/skin';
import type { Joint, Vec3 } from '../src/rig/types';

function rig(joints: Joint[]) {
  const positions = Float32Array.from(joints.flatMap((j) => j.position));
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  const materials = [new MeshStandardMaterial()];
  const indices = Uint16Array.from(joints.flatMap((j) => [Math.max(0, j.parent), 0, 0, 0]));
  const weights = Float32Array.from(joints.flatMap(() => [1, 0, 0, 0]));
  const mesh = createSkin(
    { name: 'Link', positions, geometry, materials, triangles: new Uint32Array() },
    joints,
    { indices, weights, fallbackVertices: 0, occupiedVoxels: 0 },
  );
  expect(mesh.geometry).not.toBe(geometry);
  expect(mesh.material).toBe(materials[0]);
  expect(geometry.getAttribute('skinWeight')).toBeUndefined();
  function check(points: Vec3[], rigid = true) {
    mesh.updateMatrixWorld(true);
    points.forEach((point, i) => {
      const expected = new Vector3(...point);
      expect(
        mesh.skeleton.bones[i].getWorldPosition(new Vector3()).distanceTo(expected),
      ).toBeLessThan(1e-5);
      if (rigid)
        expect(mesh.getVertexPosition(i, new Vector3()).distanceTo(expected)).toBeLessThan(1e-5);
    });
  }
  return { mesh, check };
}

const chain: Joint[] = [
  { name: 'Link', position: [1, 0, 0], parent: -1 },
  { name: 'Link', position: [3, 0, 0], parent: 0 },
  { name: 'Link.1', position: [3, 1, 0], parent: 1 },
];
const bent: Vec3[] = [
  [1, 2, 0],
  [1, 4, 0],
  [1, 4, -1],
];
it('binds in place and bends segments in the local space of the parent', () => {
  const { mesh, check } = rig(chain);
  check(chain.map((j) => j.position));
  poseSkin(mesh, chain, bent);
  check(bent);
  poseSkin(
    mesh,
    chain,
    chain.map((j) => j.position),
  );
  check(chain.map((j) => j.position));
});

it('fits off-axis and half-turn rotations of a branch, even inside another joint', () => {
  const joints: Joint[] = [
    ...chain,
    { name: 'Arm', position: [3, 0, 1], parent: 1 },
    { name: 'Wing', position: [4, 1, 1], parent: 1 },
  ];
  const { mesh, check } = rig(joints);
  for (const angle of [Math.PI, 0.4, -1.5]) {
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), angle);
    const points = joints.map(
      (j) => new Vector3(...j.position).applyQuaternion(rotation).toArray() as Vec3,
    );
    poseSkin(mesh, joints, points);
    check(points);
  }
  const flex: Vec3[] = [...bent, [1, 2, -3], [4, 8, 0]];
  poseSkin(mesh, joints, flex);
  check(flex, false);
});

it('bakes named tracks with no changes to the preview and replays exact joint poses', () => {
  const { mesh, check } = rig(chain);
  const rest = chain.map((j) => j.position);
  const clip = makeClip(mesh, chain, [rest, bent, rest], 30);
  expect(new Set(clip.tracks.map((t) => t.name)).size).toBe(6);
  expect(clip.duration).toBeCloseTo(2 / 30);
  check(rest);
  const mixer = new AnimationMixer(mesh);
  mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
  mixer.setTime(1 / 30);
  check(bent);
});

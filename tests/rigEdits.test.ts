import { AnimationMixer, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { addBranch, freshRig, motionLoop, placeJoint, putPose, removeTip } from '../src/rig/edits';
import { demoKeys, demoMesh } from '../src/rig/manta';
import { simulate } from '../src/rig/physics';
import { createSkin, makeClip } from '../src/rig/skin';
import type { Joint, Vec3 } from '../src/rig/types';
import { voxelWeights } from '../src/rig/voxelWeights';

function example() {
  const joints: Joint[] = [
    { name: 'Base', parent: -1, position: [0, 1, 0] },
    { name: 'Spur', parent: 0, position: [1, 1, 0] },
    { name: 'Stem', parent: 0, position: [0, 2, 0] },
    { name: 'Tip', parent: 2, position: [0, 3, 0] },
  ];
  const rest = joints.map((j) => j.position);
  // A quarter turn clockwise and a translation.
  const turned: Vec3[] = rest.map(([x, y, z]) => [4 + y - 1, 2 - x, z]);
  return {
    ...freshRig(joints, [
      { frame: 0, positions: rest },
      { frame: 17, positions: turned },
    ]),
    pins: [1, 3],
  };
}

function checkSpans(joints: Joint[], positions: Vec3[]) {
  expect(positions).toHaveLength(joints.length);
  joints.forEach(({ parent, position }, i) => {
    if (parent < 0) return;
    const span = new Vector3(...position).distanceTo(new Vector3(...joints[parent].position));
    expect(new Vector3(...positions[i]).distanceTo(new Vector3(...positions[parent]))).toBeCloseTo(
      span,
      6,
    );
  });
}

describe('Rig edits', () => {
  it('remaps all later parent indices, pins and keyed poses after deleting an early leaf', () => {
    const doc = example();
    const before = structuredClone(doc);
    const edited = removeTip(doc, 1);
    expect(edited.joints.map((j) => j.parent)).toEqual([-1, 0, 1]);
    expect(edited.pins).toEqual([2]);
    for (const [i, key] of edited.keys.entries()) {
      expect(key.positions).toEqual(doc.keys[i].positions.filter((_, id) => id !== 1));
      checkSpans(edited.joints, key.positions);
    }
    expect(doc).toEqual(before);
  });

  it('protects parent joints and rejects collapsed rest segments', () => {
    const doc = example();
    expect(removeTip(doc, 0)).toBe(doc);
    expect(removeTip(doc, 2)).toBe(doc);
    expect(placeJoint(doc, 2, doc.joints[3].position)).toBe(doc);
    expect(placeJoint(doc, 2, doc.joints[0].position)).toBe(doc);
  });

  it('updates the bind pose and preserves the rotation of every animated segment', () => {
    const doc = example();
    const edited = placeJoint(doc, 2, [0, 2.5, 0]);
    expect(edited.keys[0].positions).toEqual(edited.joints.map((j) => j.position));
    const [, turned] = edited.keys;
    expect(turned.positions[2][0]).toBeCloseTo(5.5);
    expect(turned.positions[2][1]).toBeCloseTo(2);
    expect(turned.positions[3][0]).toBeCloseTo(6);
    checkSpans(edited.joints, turned.positions);
    expect(doc.keys[1].positions[2]).toEqual([5, 2, 0]);
  });

  it('extends each pose when branching and supports undoing that branch by removing its tip', () => {
    const doc = example();
    const extended = addBranch(doc, 2);
    expect(extended.joints.at(-1)?.parent).toBe(2);
    const offset = extended.keys.map(({ positions }) =>
      positions.at(-1)!.map((v, i) => v - positions[2][i]),
    );
    expect(offset[1][0]).toBeCloseTo(offset[0][1]);
    expect(offset[1][1]).toBeCloseTo(-offset[0][0]);
    for (const key of extended.keys) checkSpans(extended.joints, key.positions);
    expect(removeTip(extended, doc.joints.length)).toEqual(doc);
  });

  it('inserts guide poses in time order and replaces only the matching frame', () => {
    const doc = example();
    const inserted = putPose(doc, { frame: 8, positions: doc.keys[1].positions });
    const replacement = { frame: 8, positions: doc.keys[0].positions };
    const edited = putPose(inserted, replacement);
    expect(edited.keys).toEqual([doc.keys[0], replacement, doc.keys[1]]);
    expect(inserted.keys[1].positions).toEqual(doc.keys[1].positions);
  });
});

describe('Procedural motion loops', () => {
  it.each(['wave', 'sway', 'bounce'] as const)(
    'builds a closed %s cycle with editable poses',
    (mode) => {
      const doc = example();
      const before = structuredClone(doc);
      const loop = motionLoop(doc, doc.keys[1].positions, mode);
      expect(loop.keys[0].frame).toBe(0);
      expect(loop.keys.at(-1)?.frame).toBe(doc.end);
      expect(loop.keys.at(-1)?.positions).toEqual(loop.keys[0].positions);
      expect(loop.keys[2].positions).not.toEqual(loop.keys[0].positions);
      expect(loop.pins).toEqual([0, 1, 3]);
      for (const [i, key] of loop.keys.entries()) {
        if (i) expect(key.frame).toBeGreaterThan(loop.keys[i - 1].frame);
        checkSpans(loop.joints, key.positions);
      }
      expect(doc).toEqual(before);
    },
  );

  it('does not duplicate rounded frames or the root pin on short loops', () => {
    const doc = { ...example(), end: 3, pins: [0] };
    const loop = motionLoop(doc, doc.keys[0].positions, 'wave');
    expect(loop.keys.map((k) => k.frame)).toEqual([0, 1, 2, 3]);
    expect(loop.pins).toEqual([0]);
  });
});

it('binds the Manta and plays a simulated in-between through the generated animation clip', () => {
  const data = demoMesh();
  const joints = data.joints!;
  const doc = freshRig(joints, demoKeys(joints));
  const binding = voxelWeights(data.positions, data.triangles, joints, 32);
  expect(binding.occupiedVoxels).toBeGreaterThan(0);
  const frames = simulate(joints, doc.keys, doc.pins, doc.end, doc.settings);
  expect(frames.at(-1)).toEqual(frames[0]);
  const mesh = createSkin(data, joints, binding);
  const clip = makeClip(mesh, joints, frames, doc.settings.fps);
  const mixer = new AnimationMixer(mesh);
  try {
    expect(clip.validate()).toBe(true);
    expect(clip.duration).toBeCloseTo(doc.end / doc.settings.fps);
    mixer.clipAction(clip).play();
    const frame = 18;
    mixer.setTime(frame / doc.settings.fps);
    mesh.updateMatrixWorld(true);
    for (const [i, bone] of mesh.skeleton.bones.entries()) {
      const expected = new Vector3(...frames[frame][i]);
      expect(bone.getWorldPosition(new Vector3()).distanceTo(expected)).toBeLessThan(1e-5);
    }
    // Sample a real wing vertex so a clip driving an unbound skeleton also fails.
    const vertices = mesh.geometry.getAttribute('position');
    let tip = 0;
    for (let i = 1; i < vertices.count; i++) if (vertices.getX(i) > vertices.getX(tip)) tip = i;
    const rest = new Vector3().fromBufferAttribute(vertices, tip);
    const deformed = mesh.getVertexPosition(tip, new Vector3());
    expect(deformed.distanceTo(rest)).toBeGreaterThan(0.03);
  } finally {
    mixer.stopAllAction();
    mixer.uncacheRoot(mesh);
    mesh.skeleton.dispose();
    mesh.geometry.dispose();
    data.geometry.dispose();
    data.materials.forEach((m) => m.dispose());
  }
});

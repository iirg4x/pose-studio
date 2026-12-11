import { Quaternion, Vector3 } from 'three';
import type { Joint, PoseKey, Vec3 } from './types';
import type { RigDocument } from './rigProject';

export function freshRig(joints: Joint[], keys: PoseKey[] = []): RigDocument {
  return {
    joints,
    keys,
    pins: [0],
    resolution: 64,
    refine: true,
    learning: 0.65,
    contacts: 'floor',
    end: keys.at(-1)?.frame || 72,
    settings: {
      fps: 30,
      ground: 0,
      gravity: keys.length ? 1.8 : 9.81,
      damping: 0.32,
      stiffness: 0.45,
      strength: 0.8,
    },
  };
}
export function putPose(doc: RigDocument, key: PoseKey) {
  return {
    ...doc,
    keys: [...doc.keys.filter((k) => k.frame !== key.frame), key].sort((a, b) => a.frame - b.frame),
  };
}

const edge = (a: Vec3, b: Vec3) => new Vector3(...b).sub(new Vector3(...a));
// Reconstruct every existing pose with its original edge rotations but the
// new rest lengths and directions. This keeps rig refinement non-destructive.
export function placeJoint(doc: RigDocument, index: number, position: Vec3) {
  const joints = doc.joints.map((joint, i) => (i === index ? { ...joint, position } : joint));
  if (
    joints.some(
      ({ parent, position }) =>
        parent >= 0 && edge(joints[parent].position, position).length() < 1e-7,
    )
  )
    return doc;
  const keys = doc.keys.map((key) => {
    const positions: Vec3[] = [];
    joints.forEach(({ parent, position }, id) => {
      if (parent < 0) {
        positions.push(
          new Vector3(...key.positions[id]).add(edge(doc.joints[id].position, position)).toArray(),
        );
        return;
      }
      const rotation = new Quaternion().setFromUnitVectors(
        edge(doc.joints[parent].position, doc.joints[id].position).normalize(),
        edge(key.positions[parent], key.positions[id]).normalize(),
      );
      positions.push(
        edge(joints[parent].position, position)
          .applyQuaternion(rotation)
          .add(new Vector3(...positions[parent]))
          .toArray(),
      );
    });
    return { ...key, positions };
  });
  return { ...doc, joints, keys };
}

export function addBranch(doc: RigDocument, from: number) {
  const { joints } = doc;
  if (joints.length >= 128) return doc;
  const parent = joints[from].parent;
  const rest = joints.map((j) => j.position);
  const direction = parent < 0 ? new Vector3(1, 0, 0) : edge(rest[parent], rest[from]).normalize();
  const axis = Math.abs(direction.y) > 0.85 ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0);
  const siblings = joints.filter((j) => j.parent === from).length;
  direction.applyAxisAngle(axis, siblings * 1.05).multiplyScalar(0.15);
  const extend = (points: Vec3[]) => {
    const local = direction.clone();
    if (parent >= 0)
      local.applyQuaternion(
        new Quaternion().setFromUnitVectors(
          edge(rest[parent], rest[from]).normalize(),
          edge(points[parent], points[from]).normalize(),
        ),
      );
    return new Vector3(...points[from]).add(local).toArray();
  };
  return {
    ...doc,
    joints: [
      ...joints,
      { name: 'Joint ' + (joints.length + 1), parent: from, position: extend(rest) },
    ],
    keys: doc.keys.map((k) => ({ ...k, positions: [...k.positions, extend(k.positions)] })),
  };
}
export function removeTip(doc: RigDocument, id: number) {
  if (!id || doc.joints.length <= 2 || doc.joints.some((j) => j.parent === id)) return doc;
  const remap = (i: number) => (i > id ? i - 1 : i);
  const paint = doc.paint?.map((row) => {
    const mapped: typeof row = [...row];
    for (let i = 1; i <= 4; i++) {
      mapped[i] = remap(row[i] === id ? doc.joints[id].parent : row[i]);
      for (let j = 1; j < i; j++)
        if (mapped[j] === mapped[i]) {
          mapped[j + 4] += mapped[i + 4];
          mapped[i + 4] = 0;
          break;
        }
    }
    return mapped;
  });
  return {
    ...doc,
    ...(paint ? { paint } : {}),
    joints: doc.joints.filter((_, i) => i !== id).map((j) => ({ ...j, parent: remap(j.parent) })),
    pins: doc.pins.filter((i) => i !== id).map(remap),
    keys: doc.keys.map((k) => ({ ...k, positions: k.positions.filter((_, i) => i !== id) })),
  };
}

export type Rhythm = 'wave' | 'sway' | 'bounce';
// A traveling phase offset follows the hierarchy instead of named limbs.
// Generate editable guide poses. The same physics pass drives the in-betweens.
export function motionLoop(doc: RigDocument, base: Vec3[], mode: Rhythm) {
  const depth: number[] = [];
  doc.joints.forEach(({ parent }) => depth.push(parent < 0 ? 0 : depth[parent] + 1));
  const steps = Math.min(8, doc.end);
  const keys: PoseKey[] = [];
  const up = new Vector3(0, 1, 0);
  for (let step = 0; step <= steps; step++) {
    const phase = (step === steps ? 0 : step / steps) * 2 * Math.PI;
    const positions: Vec3[] = [];
    doc.joints.forEach(({ parent }, id) => {
      if (parent < 0) {
        const [x, y, z] = base[id];
        positions.push([x, y + (mode === 'bounce' ? 0.34 * (1 - Math.cos(phase)) * 0.5 : 0), z]);
        return;
      }
      const link = edge(base[parent], base[id]);
      if (mode === 'wave') {
        const axis = new Vector3().crossVectors(link, up);
        if (axis.lengthSq() < 1e-9) axis.set(0, 0, 1);
        const lag = (depth[id] - 1) * 0.6;
        link.applyAxisAngle(axis.normalize(), 0.32 * (Math.sin(phase - lag) + Math.sin(lag)));
      }
      if (mode === 'sway') link.applyAxisAngle(new Vector3(0, 0, 1), 0.28 * Math.sin(phase));
      positions.push(link.add(new Vector3(...positions[parent])).toArray());
    });
    keys.push({ frame: Math.round((step / steps) * doc.end), positions });
  }
  return { ...doc, keys, pins: doc.pins.includes(0) ? doc.pins : [0, ...doc.pins] };
}

import { Matrix4, Vector3, type SkinnedMesh } from 'three';
import type { MannyRig } from '../scene/rig';
import { skinWeightFor } from '../scene/skinInfluences';
import { position, segmentDistance } from './contactGeometry';
import { edgeSign, leverDepth, leverArm, leverRadius, railHalf } from './doorMotion';
import type { Side } from './physicalModel';

const digits = ['thumb', 'index', 'middle', 'ring', 'pinky'];
type Patch = { mesh: SkinnedMesh; vertices: { id: number; bone: string; digit: number }[] };
const surfaceMap = new WeakMap<MannyRig, Map<Side, Patch[]>>();
function surface(rig: MannyRig, side: Side) {
  let cache = surfaceMap.get(rig);
  if (!cache) surfaceMap.set(rig, (cache = new Map()));
  const found = cache.get(side);
  if (found) return found;
  const patches: Patch[] = [];
  const matches = (name: string) =>
    name.endsWith('_' + side) && /^(thumb|hand|index|middle|ring|pinky)_/.test(name);
  rig.root.traverse((o) => {
    const mesh = o as SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const vertices: Patch['vertices'] = [];
    const { position, skinIndex } = mesh.geometry.attributes;
    for (let id = 0; id < position.count; id++) {
      if (skinWeightFor(mesh, id, matches) < 0.29) continue;
      const bone = mesh.skeleton.bones[skinIndex.getX(id)].name;
      vertices.push({ id, bone, digit: digits.indexOf(bone.split('_')[0]) });
    }
    if (vertices.length) patches.push({ mesh, vertices });
  });
  cache.set(side, patches);
  return patches;
}

const stemRadius = 0.0155;
const nearEnd = 0.007,
  farEnd = 0.0825 - stemRadius;
export function hardware(world: Matrix4, side: Side) {
  const sign = edgeSign(side);
  const at = (x: number, z: number) => new Vector3(x * sign, 0, z).applyMatrix4(world);
  const bars = [0, 2 * leverDepth].flatMap((z, i) => {
    const axis = i ? -1 : 1;
    return [
      { a: at(0.007 - railHalf, z), b: at(0.007 + railHalf, z), r: leverRadius },
      { a: at(leverArm, z + axis * nearEnd), b: at(leverArm, z + axis * farEnd), r: stemRadius },
    ];
  });
  return (a: Vector3, b: Vector3) =>
    Math.min(...bars.map((q) => segmentDistance(a, b, q.a, q.b) - q.r));
}

/** Sample the posed hand itself against both finite bars and their stems.
 * A wrist target alone misses collisions while fingers are still closing,
 * and a large hand capsule cannot distinguish a wrap from a penetration. */
export function leverSurface(
  rig: MannyRig,
  side: Side,
  handle: Matrix4,
  frame: Matrix4,
  active: boolean,
) {
  const sign = edgeSign(side);
  const local = handle.clone().invert();
  const wrist = position(rig.bones.get('hand_' + side)!.matrixWorld).applyMatrix4(local);
  let penetration = 0,
    bone = 'hand_' + side;
  if (
    !active &&
    Math.hypot(wrist.x, wrist.y, Math.max(0, Math.abs(wrist.z - leverDepth) - leverDepth)) > 0.36
  )
    return { gap: 0, penetration, bone };
  const gaps = digits.map(() => Infinity);
  const v = new Vector3();
  for (const { mesh, vertices } of surface(rig, side)) {
    const worldToBar = local.clone().multiply(mesh.matrixWorld);
    for (const { id, bone: name, digit } of vertices) {
      const { x, y, z } = mesh.getVertexPosition(id, v).applyMatrix4(worldToBar);
      const axial = Math.max(0, Math.abs(x - sign * 0.007) - railHalf);
      const depth = Math.min(z, 2 * leverDepth - z);
      const bar = Math.sqrt(axial * axial + y * y + depth * depth) - leverRadius;
      const dz = Math.max(0, nearEnd - depth, depth - farEnd);
      const dx = x - sign * leverArm;
      const stem = Math.sqrt(dx * dx + y * y + dz * dz) - stemRadius;
      const hit = Math.max(-bar, -stem);
      if (hit > penetration) {
        penetration = hit;
        bone = name;
      }
      if (active && digit >= 0) {
        const nearGap =
          z <= leverDepth ? bar : Math.sqrt(axial * axial + y * y + z * z) - leverRadius;
        gaps[digit] = Math.min(gaps[digit], nearGap);
      }
    }
  }
  if (!active) return { gap: 0, penetration, bone };
  // Thumb opposition plus two separate curls around the near lever.
  // Require the distal joint to return toward the thumb. An open hand
  // happens to leave the metacarpals near the metal too.
  const wraps = digits.slice(1).map((finger, j) => {
    const joint = (i: number) =>
      position(rig.bones.get(finger + '_0' + i + '_' + side)!.matrixWorld).applyMatrix4(frame);
    const a = joint(1),
      b = joint(2),
      c = joint(3);
    return Math.max(gaps[j + 1], leverRadius - sign * a.x, leverRadius + sign * c.x, b.y - c.y);
  });
  const gap = Math.max(0, gaps[0], wraps.sort((a, b) => a - b)[1]);
  if (!Number.isFinite(gap))
    throw Error('Cannot measure the visible grip. Check the hand skin and lever dimensions.');
  return { gap, penetration, bone };
}

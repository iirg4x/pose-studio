import {
  AnimationClip,
  Bone,
  BufferAttribute,
  Matrix4,
  PropertyBinding,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  Sphere,
  Vector3,
  VectorKeyframeTrack,
} from 'three';
import type { Joint, MeshData, Vec3, WeightResult } from './types';

/** A segment is driven by the rotation of its parent. Rest axes coincide
 * with mesh axes, so binding never rotates an imported mesh into a T-pose. */
export function createSkin(data: MeshData, joints: Joint[], binding: WeightResult): SkinnedMesh {
  const count = data.geometry.getAttribute('position').count;
  if (
    !joints.length ||
    binding.weights.length !== 4 * count ||
    binding.indices.length !== 4 * count
  )
    throw Error('Skin weights must match the mesh and rig.');

  const names = new Set([data.name]);
  const bones: Bone[] = [];
  for (const { name, position, parent } of joints) {
    if (bones.length ? !bones[parent] : parent !== -1)
      throw Error('Each joint must follow its parent in the rig.');
    const bone = new Bone();
    const base = PropertyBinding.sanitizeNodeName(name) || 'Joint';
    bone.name = base;
    for (let suffix = 2; names.has(bone.name); suffix++) bone.name = base + '_' + suffix;
    names.add(bone.name);
    bone.position.fromArray(position);
    if (parent >= 0) {
      bone.position.sub(new Vector3(...joints[parent].position));
      bones[parent].add(bone);
    }
    bones.push(bone);
  }
  const geometry = data.geometry.clone();
  geometry.setAttribute('skinIndex', new BufferAttribute(binding.indices, 4));
  geometry.setAttribute('skinWeight', new BufferAttribute(binding.weights, 4));
  const mesh = new SkinnedMesh(
    geometry,
    data.materials.length === 1 ? data.materials[0] : data.materials,
  );
  mesh.name = data.name;
  mesh.frustumCulled = false;
  mesh.add(bones[0]);
  mesh.bind(new Skeleton(bones));
  return mesh;
}

// The unit eigenvector with the largest eigenvalue maximizes agreement with
// all outgoing segments. A symmetric Jacobi solve also works for half turns,
// where a rotation iteration initialized at the identity can get stuck.
function principalRotation(a: Float64Array, basis: Float64Array, out: Quaternion) {
  basis.fill(0);
  for (let i = 0; i < 4; i++) basis[5 * i] = 1;
  for (let sweep = 0; sweep < 10; sweep++) {
    let changed = false;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 4; q++) {
        const off = a[4 * p + q];
        if (Math.abs(off) < 1e-12) continue;
        changed = true;
        const tau = (a[5 * q] - a[5 * p]) / (2 * off);
        const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t),
          s = t * c;
        a[5 * p] -= t * off;
        a[5 * q] += t * off;
        a[4 * p + q] = a[4 * q + p] = 0;
        for (let k = 0; k < 4; k++) {
          const i = 4 * k + p,
            j = 4 * k + q;
          if (k !== p && k !== q) {
            const u = a[i],
              v = a[j];
            a[i] = a[4 * p + k] = c * u - s * v;
            a[j] = a[4 * q + k] = s * u + c * v;
          }
          const u = basis[i],
            v = basis[j];
          basis[i] = c * u - s * v;
          basis[j] = s * u + c * v;
        }
      }
    }
    if (!changed) break;
  }
  let best = 3;
  for (let i = 0; i < 3; i++) if (a[5 * i] > a[5 * best]) best = i;
  out.set(basis[best], basis[4 + best], basis[8 + best], basis[12 + best]).normalize();
}

/** Scratch storage is shared by preview and bake. No per-frame bone
 * allocations and no dependence on the order in which frames are visited. */
function prepare(joints: Joint[]) {
  const nodes = joints.map(({ parent, position }) => ({
    parent,
    children: [] as number[],
    rest: new Vector3(...position),
    position: new Vector3(),
    rotation: new Quaternion(),
    inverse: new Quaternion(),
  }));
  nodes.forEach(({ parent, rest }, i) => {
    if (parent < 0) return;
    nodes[parent].children.push(i);
    rest.sub(new Vector3(...joints[parent].position));
  });
  const boneInverse = new Quaternion(),
    fromChild = new Vector3(),
    toChild = new Vector3();
  const origin = new Vector3(),
    matrix = new Float64Array(16),
    basis = new Float64Array(16);
  return (points: Vec3[]) => {
    if (points.length !== nodes.length) throw Error('Pose does not match the rig.');
    for (let i = 0; i < nodes.length; i++) {
      const { parent, position, rotation, inverse, children } = nodes[i];
      if (parent < 0) {
        position.fromArray(points[i]);
        inverse.identity();
      } else inverse.copy(nodes[parent].inverse);
      origin.fromArray(points[i]);
      rotation.identity();
      if (children.length > 1) matrix.fill(0);
      for (const id of children) {
        // Fit in parent space. The actual displacement is kept intact so
        // branches which bend independently still meet at the solved joints.
        const { rest, position: offset } = nodes[id];
        offset.fromArray(points[id]).sub(origin).applyQuaternion(inverse);
        if (!rest.lengthSq() || !offset.lengthSq()) continue;
        if (children.length === 1) {
          rotation.setFromUnitVectors(
            fromChild.copy(rest).normalize(),
            toChild.copy(offset).normalize(),
          );
          break;
        }
        // Quaternion form of the least-squares rigid alignment objective.
        const { x, y, z } = rest,
          { x: u, y: v, z: w } = offset;
        matrix[0] += x * u - y * v - z * w;
        matrix[5] += y * v - x * u - z * w;
        matrix[10] += z * w - x * u - y * v;
        matrix[15] += x * u + y * v + z * w;
        matrix[4] = matrix[1] += x * v + y * u;
        matrix[8] = matrix[2] += x * w + z * u;
        matrix[9] = matrix[6] += y * w + z * v;
        matrix[12] = matrix[3] += y * w - z * v;
        matrix[13] = matrix[7] += z * u - x * w;
        matrix[14] = matrix[11] += x * v - y * u;
      }
      if (children.length > 1) {
        // Prefer minimal local twist when a branch is collinear.
        matrix[15] += 1e-10;
        principalRotation(matrix, basis, rotation);
      }
      inverse.premultiply(boneInverse.copy(rotation).invert());
      for (const id of children) nodes[id].position.applyQuaternion(boneInverse);
    }
    return nodes;
  };
}

const solvers = new WeakMap<Joint[], ReturnType<typeof prepare>>();
function solver(joints: Joint[]) {
  let solve = solvers.get(joints);
  if (!solve) solvers.set(joints, (solve = prepare(joints)));
  return solve;
}

/** Rest-to-world transforms for CPU deformation. Rows are packed as 3x4 affine
 * matrices in a reusable buffer, using exactly the same rotations as the rig. */
export function createSkinPalette(joints: Joint[]) {
  const solve = solver(joints);
  const rotation = new Quaternion();
  const matrix = new Matrix4();
  const palette = new Float64Array(joints.length * 12);
  return (points: Vec3[]) => {
    const nodes = solve(points);
    for (let i = 0; i < joints.length; i++) {
      const m = matrix.makeRotationFromQuaternion(
        rotation.copy(nodes[i].inverse).invert(),
      ).elements;
      const [x, y, z] = joints[i].position;
      // A rest point v moves to R (v - restJoint) + posedJoint.
      for (let axis = 0; axis < 3; axis++) {
        const offset = 12 * i + 4 * axis;
        palette[offset] = m[axis];
        palette[offset + 1] = m[axis + 4];
        palette[offset + 2] = m[axis + 8];
        palette[offset + 3] = points[i][axis] - m[axis] * x - m[axis + 4] * y - m[axis + 8] * z;
      }
    }
    return palette;
  };
}

export function poseSkin(mesh: SkinnedMesh, joints: Joint[], positions: Vec3[]) {
  const nodes = solver(joints)(positions);
  for (let i = 0; i < nodes.length; i++) {
    const bone = mesh.skeleton.bones[i];
    bone.position.copy(nodes[i].position);
    bone.quaternion.copy(nodes[i].rotation);
  }
  mesh.updateMatrixWorld(true);
  // Three uses the sphere for sorting even with frustum culling off. Enclose
  // all rigid images of the rest sphere in O(bones), avoiding a CPU skinning
  // pass over every vertex. Their convex blends lie inside the same sphere.
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  const rest = mesh.geometry.boundingSphere!;
  const bounds = (mesh.boundingSphere ??= new Sphere());
  bounds.center.copy(nodes[0].position);
  const center = new Vector3(),
    rotation = new Quaternion();
  let maxDistanceSq = 0;
  for (let i = 0; i < nodes.length; i++) {
    center
      .fromArray(joints[i].position)
      .sub(rest.center)
      .negate()
      .applyQuaternion(rotation.copy(nodes[i].inverse).invert());
    const [x, y, z] = positions[i];
    center.x += x;
    center.y += y;
    center.z += z;
    maxDistanceSq = Math.max(maxDistanceSq, bounds.center.distanceToSquared(center));
  }
  bounds.radius = rest.radius + Math.sqrt(maxDistanceSq);
  if (mesh.boundingBox) bounds.getBoundingBox(mesh.boundingBox);
}

export function makeClip(
  mesh: SkinnedMesh,
  joints: Joint[],
  frames: Vec3[][],
  fps: number,
): AnimationClip {
  if (!frames.length || !Number.isFinite(fps) || fps <= 0)
    throw Error('Animation needs frames and a positive frame rate.');
  const solve = solver(joints);
  const times = Float32Array.from({ length: frames.length }, (_, i) => i / fps);
  const tracks = mesh.skeleton.bones.map(({ name }) => ({
    name,
    translations: new Float32Array(3 * frames.length),
    rotations: new Float32Array(4 * frames.length),
  }));
  const previous = new Quaternion();
  frames.forEach((points, f) => {
    const nodes = solve(points);
    for (let i = 0; i < nodes.length; i++) {
      const { position, rotation } = nodes[i],
        { translations, rotations } = tracks[i];
      position.toArray(translations, 3 * f);
      // q and -q rotate identically. Choose the same hemisphere as the
      // previous sample to avoid interpolating across the long arc.
      const offset = 4 * f;
      rotation.toArray(rotations, offset);
      if (f && previous.fromArray(rotations, offset - 4).dot(rotation) < 0)
        for (let j = 0; j < 4; j++) rotations[offset + j] *= -1;
    }
  });
  return new AnimationClip(
    'Motion',
    -1,
    tracks.flatMap(({ name, translations, rotations }) => [
      new VectorKeyframeTrack(name + '.position', times, translations),
      new QuaternionKeyframeTrack(name + '.quaternion', times, rotations),
    ]),
  );
}

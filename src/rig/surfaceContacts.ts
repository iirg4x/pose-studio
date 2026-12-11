import { solvePose } from './physics';
import { createSkinPalette } from './skin';
import type { Joint, Vec3, WeightResult } from './types';

type Deform = (points: Vec3[]) => Float32Array;

/** Linear blend skinning for the motion worker. The result is borrowed until
 * the next call. No renderer, geometry copies, or temporary vertex objects. */
export function createDeformer(
  joints: Joint[],
  positions: Float32Array,
  { indices, weights }: WeightResult,
): Deform {
  if (
    !joints.length ||
    positions.length % 3 ||
    indices.length !== (positions.length / 3) * 4 ||
    weights.length !== indices.length
  )
    throw Error('Skin weights must match the mesh and rig.');
  const palette = createSkinPalette(joints);
  const world = new Float32Array(positions.length);
  return (points) => {
    const m = palette(points);
    for (let v = 0, s = 0; v < positions.length; v += 3, s += 4) {
      const x = positions[v],
        y = positions[v + 1],
        z = positions[v + 2];
      let px = 0,
        py = 0,
        pz = 0;
      for (let k = s; k < s + 4; k++) {
        const w = weights[k];
        if (!w) continue;
        const b = 12 * indices[k];
        px += w * (x * m[b] + y * m[b + 1] + z * m[b + 2] + m[b + 3]);
        py += w * (x * m[b + 4] + y * m[b + 5] + z * m[b + 6] + m[b + 7]);
        pz += w * (x * m[b + 8] + y * m[b + 9] + z * m[b + 10] + m[b + 11]);
      }
      world[v] = px;
      world[v + 1] = py;
      world[v + 2] = pz;
    }
    return world;
  };
}

// Rotate the free end about its fixed neighbor. Lifting world Y directly
// would fail for a vertical segment or a contact beyond the pinned end.
function pivotTarget(fixed: Vec3, handle: Vec3, contact: Vec3, lift: number): Vec3 {
  let x = contact[0] - fixed[0],
    z = contact[2] - fixed[2];
  const y = contact[1] - fixed[1];
  const horizontal = Math.hypot(x, z);
  const radius = Math.hypot(horizontal, y);
  if (radius < 1e-10) return handle;
  const dx = handle[0] - fixed[0],
    dy = handle[1] - fixed[1],
    dz = handle[2] - fixed[2];
  if (horizontal > 1e-10) {
    x /= horizontal;
    z /= horizontal;
  } else {
    const span = Math.hypot(dx, dz);
    x = span ? dx / span : 1;
    z = span ? dz / span : 0;
  }
  const angle = Math.min(
    Math.PI / 4,
    Math.asin(Math.min(1, (y + lift) / radius)) - Math.atan2(y, horizontal),
  );
  const along = dx * x + dz * z;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const shift = along * (c - 1) - dy * s;
  return [handle[0] + shift * x, fixed[1] + along * s + dy * c, handle[2] + shift * z];
}

function distanceSq(a: Vec3, b: Vec3) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

/** Resolve surface penetration without changing the authored pose or absolute
 * pins. An overconstrained rig can retain contact, so only accept corrections
 * that improve the mesh over all vertices. */
export function resolveFloor(
  joints: Joint[],
  points: Vec3[],
  pins: number[],
  ground: number,
  binding: WeightResult,
  deform: Deform,
): Vec3[] {
  const world = deform(points);
  let minY = Infinity;
  for (let i = 1; i < world.length; i += 3) minY = Math.min(minY, world[i]);
  if (minY >= ground) return points;
  if (!pins.length) {
    const lift = ground - minY;
    return points.map(([x, y, z]) => [x, y + lift, z]);
  }

  const fixed = new Set(pins);
  const children = joints.map((): number[] => []);
  for (let i = 0; i < joints.length; i++)
    if (joints[i].parent >= 0) children[joints[i].parent].push(i);
  // The parent owns each outgoing segment. A leaf inherits its parent's
  // orientation, so use its incoming segment for explicit tip weights.
  const edges = children.map((list, i) => (list.length ? list : [joints[i].parent]));
  const immobile = edges.map((list, i) =>
    list.every((j) => j < 0 || (fixed.has(i) && fixed.has(j))),
  );
  // Pins at both ends of a fully extended chain leave no space to bend.
  // A finite IK pass can appear to succeed by stretching that chain. Do
  // not accept more span error than the original pose or solver tolerance.
  const spans = joints.map(({ parent, position }, i) => {
    if (parent < 0) return null;
    const rest = Math.sqrt(distanceSq(position, joints[parent].position));
    const initial = Math.sqrt(distanceSq(points[i], points[parent]));
    const tolerance = Math.max(1e-7, rest * 1e-4, Math.abs(initial - rest) + 1e-8);
    return { parent, rest, tolerance };
  });
  const { indices, weights } = binding;

  function scan(vertices: Float32Array) {
    const scores = new Float64Array(joints.length),
      offsets = new Uint32Array(joints.length);
    let energy = 0,
      depth = 0;
    for (let v = 0, s = 0; v < vertices.length; v += 3, s += 4) {
      const d = ground - vertices[v + 1];
      if (d <= 0) continue;
      energy += d * d;
      depth = Math.max(depth, d);
      for (let k = s; k < s + 4; k++) {
        const score = d * weights[k];
        const id = indices[k];
        if (score > scores[id] && !immobile[id]) {
          scores[id] = score;
          offsets[id] = v;
        }
      }
    }
    // Keep the strongest contact on each bone before the next deformation
    // reuses this vertex buffer. A blocked contact can then be skipped cheaply.
    const contacts = [];
    for (let source = 0; source < scores.length; source++) {
      if (!scores[source]) continue;
      const v = offsets[source];
      const contact: Vec3 = [vertices[v], vertices[v + 1], vertices[v + 2]];
      contacts.push({ source, contact });
    }
    contacts.sort((a, b) => scores[a.source] - scores[b.source]);
    return { energy, depth, contacts };
  }

  let pose = points;
  let hit = scan(world);
  for (let pass = 0; pass < 8 && hit.depth > 1e-7; pass++) {
    const strongest = hit.contacts.pop();
    if (!strongest) break;
    const { source, contact } = strongest;
    let handle = -1,
      pivot = -1,
      nearest = Infinity;
    for (const other of edges[source]) {
      if (other < 0 || (fixed.has(other) && fixed.has(source))) continue;
      const moveOther =
        fixed.has(source) ||
        (!fixed.has(other) && distanceSq(pose[other], contact) < distanceSq(pose[source], contact));
      const id = moveOther ? other : source;
      const d = distanceSq(pose[id], contact);
      if (d < nearest) {
        nearest = d;
        handle = id;
        pivot = moveOther ? source : other;
      }
    }
    if (handle < 0) break;
    const p = pose[handle];
    const lift = ground - contact[1] + 1e-7;
    const target: Vec3 = fixed.has(pivot)
      ? pivotTarget(pose[pivot], p, contact, lift)
      : [p[0], p[1] + lift, p[2]];
    const next = solvePose(joints, pose, handle, target, pins);
    if (
      spans.some(
        (span, i) =>
          span &&
          Math.abs(Math.sqrt(distanceSq(next[i], next[span.parent])) - span.rest) > span.tolerance,
      )
    )
      continue;
    const candidate = scan(deform(next));
    if (candidate.energy < hit.energy && candidate.depth <= hit.depth + 1e-7) {
      pose = next;
      hit = candidate;
    }
  }
  return pose;
}

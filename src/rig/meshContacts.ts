import { branchClearance } from './branchClearance';
import { Vector3 } from 'three';
import { solvePose } from './physics';
import { createDeformer, resolveFloor } from './surfaceContacts';
import { createTriangleContacts } from './triangleContacts';
import type { TriangleContact } from './triangleContacts';
import type { Joint, Vec3, WeightResult } from './types';

type Control = { id: number; pivot: number; point: Vector3; mobility: number };
type Collider = { positions: Float32Array; triangles: Uint32Array };
const clearance = 1e-5;

// A vertex belongs to the joint driving its segment, even if it lies much
// closer to the far end. Resolve the joint first, then the mobile endpoint.
function controlsFor(
  joints: Joint[],
  pins: number[],
  triangles: Uint32Array,
  binding: WeightResult,
) {
  const fixed = new Set(pins);
  const edges = joints.map((): number[] => []);
  for (const [i, { parent }] of joints.entries()) if (parent >= 0) edges[parent].push(i);
  for (const [i, { parent }] of joints.entries())
    if (parent >= 0 && !edges[i].length) edges[i].push(parent);
  const { weights, indices } = binding;
  const support = new Vector3(),
    corner = new Vector3();
  const owners = new Map<number, number>();

  return (
    pose: Vec3[],
    world: Float32Array,
    face: number,
    normal: Vector3,
  ): Control | undefined => {
    let deepest = Infinity,
      vertex = -1;
    for (let k = 0; k < 3; k++) {
      const v = triangles[face * 3 + k];
      corner.fromArray(world, v * 3);
      const depth = corner.dot(normal);
      if (depth < deepest) {
        deepest = depth;
        vertex = v;
        support.copy(corner);
      }
    }
    // Bias the three-corner vote toward the actual penetrating corner.
    owners.clear();
    for (let k = 0; k < 3; k++) {
      const v = triangles[face * 3 + k];
      for (let q = 4 * v; q < 4 * v + 4; q++) {
        const weight = weights[q] * (v === vertex ? 2 : 1);
        if (weight) owners.set(indices[q], (owners.get(indices[q]) ?? 0) + weight);
      }
    }
    let id = -1,
      pivot = -1,
      best = 0,
      nearest = Infinity;
    for (const [owner, weight] of owners) {
      if (weight < best) continue;
      for (const other of edges[owner]) {
        for (const endpoint of [owner, other]) {
          // A free root translation cannot separate two faces on the same rig.
          if (fixed.has(endpoint) || (joints[endpoint].parent < 0 && !pins.length)) continue;
          const d = corner.fromArray(pose[endpoint]).distanceToSquared(support);
          if (weight > best || d < nearest) {
            best = weight;
            nearest = d;
            id = endpoint;
            pivot = endpoint === owner ? other : owner;
          }
        }
      }
    }
    if (id < 0) return;
    // A blend with fully anchored segments attenuates the displacement of
    // this corner. Compensate for that share, capped for weak influences.
    let immobile = 0;
    for (let q = 4 * vertex; q < 4 * vertex + 4; q++) {
      const owner = indices[q];
      if (weights[q] && fixed.has(owner) && edges[owner].every((other) => fixed.has(other)))
        immobile += weights[q];
    }
    return { id, pivot, point: support.clone(), mobility: Math.max(0.5, 1 - immobile) };
  };
}

// When the pivot is planted, turn the lever about the contact's tangent.
// Its projection onto the normal must grow by the penetration distance.
function push(pose: Vec3[], control: Control, normal: Vector3, distance: number, pins: number[]) {
  const { id, pivot, point } = control;
  distance /= control.mobility;
  if (!pins.includes(pivot)) return normal.clone().multiplyScalar(distance);
  const origin = new Vector3(...pose[pivot]);
  const lever = new Vector3(...pose[id]).sub(origin);
  const r = point.sub(origin);
  const radius = r.length();
  if (radius < 1e-9) return new Vector3();
  const axis = new Vector3().crossVectors(r, normal);
  const projected = r.dot(normal);
  const angle =
    Math.asin(Math.min(1, (projected + distance) / radius)) - Math.atan2(projected, axis.length());
  if (axis.lengthSq() < 1e-16) axis.crossVectors(lever, normal);
  if (axis.lengthSq() < 1e-16)
    axis.set(Math.abs(normal.x) < 0.9 ? 1 : 0, Math.abs(normal.x) < 0.9 ? 0 : 1, 0).cross(normal);
  return lever
    .clone()
    .applyAxisAngle(axis.normalize(), Math.min(Math.PI / 4, angle))
    .sub(lever);
}

function spanSafe(joints: Joint[], start: Vec3[], next: Vec3[]) {
  const a = new Vector3(),
    b = new Vector3();
  const distance = (p: Vec3, q: Vec3) => a.fromArray(p).distanceTo(b.fromArray(q));
  return joints.every(({ position, parent }, i) => {
    if (parent < 0) return true;
    const rest = distance(position, joints[parent].position);
    const budget = Math.max(
      1e-7,
      rest * 1e-4,
      Math.abs(distance(start[i], start[parent]) - rest) + 1e-8,
    );
    return Math.abs(distance(next[i], next[parent]) - rest) <= budget;
  });
}

function respond(
  joints: Joint[],
  pose: Vec3[],
  pins: number[],
  world: Float32Array,
  hits: TriangleContact[],
  control: ReturnType<typeof controlsFor>,
) {
  const moves = new Map<number, Vector3>();
  // Project onto each contact in order of increasing penetration. A dense
  // patch of triangles must not multiply the requested displacement.
  function add(id: number, delta: Vector3) {
    const squared = delta.lengthSq();
    if (squared < 1e-16) return;
    const total = moves.get(id);
    if (total) total.addScaledVector(delta, Math.max(0, 1 - total.dot(delta) / squared));
    else moves.set(id, delta);
  }
  for (const hit of hits.sort((a, b) => a.depth - b.depth)) {
    const normal = new Vector3(...hit.normal);
    const depth = hit.depth + clearance;
    if (hit.external && !pins.length) {
      add(0, normal.multiplyScalar(depth));
      continue;
    }
    const a = control(pose, world, hit.a, normal);
    const reverse = normal.clone().negate();
    const b = hit.external ? undefined : control(pose, world, hit.b, reverse);
    if (a && b && a.id === b.id) continue;
    const distance = a && b ? depth * 0.5 : depth;
    if (a) add(a.id, push(pose, a, normal, distance, pins));
    if (b) add(b.id, push(pose, b, reverse, distance, pins));
  }
  let next = pose;
  const ranked = [...moves].sort((a, b) => b[1].lengthSq() - a[1].lengthSq());
  for (const [id, delta] of ranked.slice(0, 8)) {
    const target = delta.add(new Vector3(...next[id])).toArray();
    next = solvePose(joints, next, id, target, pins);
  }
  return next;
}

// Keep a persistent external contact on the side it first approached. If a
// face's centroid crosses the plane between frames, the shortest correction
// alone would abruptly pull it through the other side of the collider.
function orientContact(
  hit: TriangleContact,
  previous: Vec3,
  vertices: Float32Array,
  triangles: Uint32Array,
  obstacle: Collider,
) {
  const n = new Vector3(...previous);
  const point = new Vector3(...hit.normal);
  if (n.dot(point) >= 0) return;
  const plane = n.dot(point.fromArray(obstacle.positions, 3 * obstacle.triangles[3 * hit.b]));
  let depth = clearance;
  for (let i = 0; i < 3; i++) {
    point.fromArray(vertices, 3 * triangles[3 * hit.a + i]);
    depth = Math.max(depth, plane - n.dot(point));
  }
  hit.normal = previous;
  hit.depth = depth;
}

/** Postprocess sampled frames without editing authored keys. Preserve fixed
 * anchors and retain unresolved counts for impossible or competing contacts. */
export function solveContacts(
  joints: Joint[],
  frames: Vec3[][],
  pins: number[],
  ground: number,
  binding: WeightResult,
  positions: Float32Array,
  triangles: Uint32Array,
  self: boolean,
  obstacle?: Collider,
): { frames: Vec3[][]; corrected: number; unresolved: number } {
  const skin = createDeformer(joints, positions, binding);
  const detect =
    self || obstacle ? createTriangleContacts(positions, triangles, obstacle) : undefined;
  const control = controlsFor(joints, pins, triangles, binding);
  const clear =
    obstacle && pins.length
      ? branchClearance(joints, pins, triangles, binding, obstacle.positions)
      : null;
  // Floor and triangle queries share exactly the same deformed buffer. IK
  // always returns fresh poses, so unchanged references need no skinning.
  let last: Vec3[] | undefined, world: Float32Array;
  function deform(pose: Vec3[]) {
    if (last !== pose) {
      world = skin(pose);
      last = pose;
    }
    return world;
  }

  const sides = new Map<number, Vec3>();
  function evaluate(input: Vec3[], initial: boolean) {
    const pose = resolveFloor(joints, input, pins, ground, binding, deform);
    const vertices = deform(pose);
    let floor = 0;
    for (let i = 1; i < vertices.length; i += 3) floor = Math.max(floor, ground - vertices[i]);
    const hits = detect?.(vertices, self) ?? [];
    if (obstacle) {
      const faceCount = obstacle.triangles.length / 3;
      for (const hit of hits)
        if (hit.external) {
          const previous = sides.get(hit.a * faceCount + hit.b);
          if (previous) orientContact(hit, previous, vertices, triangles, obstacle);
        }
      if (initial) {
        sides.clear();
        for (const hit of hits) if (hit.external) sides.set(hit.a * faceCount + hit.b, hit.normal);
      }
    }
    const energy = hits.reduce((e, hit) => e + hit.depth * hit.depth, 0);
    return { pose, hits, energy, floor };
  }
  let corrected = 0,
    unresolved = 0;
  const solved = frames.map((start) => {
    let state = evaluate(start, true);
    for (let pass = 0; pass < 3 && state.hits.length; pass++) {
      const next = respond(joints, state.pose, pins, deform(state.pose), state.hits, control);
      if (next === state.pose || !spanSafe(joints, start, next)) break;
      const candidate = evaluate(next, false);
      if (candidate.floor > state.floor + 1e-6 || candidate.energy >= state.energy) break;
      state = candidate;
    }
    if (clear && state.hits.some((h) => h.external)) {
      for (const attempt of clear(state.pose, deform(state.pose), state.hits)) {
        const candidate = evaluate(attempt.points, false);
        if (candidate.floor > state.floor + 1e-6 || candidate.energy >= state.energy) continue;
        state = candidate;
        if (!state.hits.length) {
          attempt.accept();
          break;
        }
      }
    }
    if (state.hits.length || state.floor > 1e-6) unresolved++;
    if (state.pose.some((p, i) => p.some((x, k) => Math.abs(x - start[i][k]) > 1e-7))) corrected++;
    return state.pose;
  });
  return { frames: solved, corrected, unresolved };
}

import type { Joint, MotionSettings, PoseKey, Vec3 } from './types';

type Link = { a: number; b: number; length: number };
type Rig = { rest: Vec3[]; bones: Link[]; braces: Link[] };
const copy = (points: Vec3[]) => points.map((p): Vec3 => [...p]);
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

// Topology and bone spans are the only rig-specific data. Bracing a fork
// preserves the shape of a branching bone while allowing each child to bend.
function compile(joints: Joint[]): Rig {
  const rest = joints.map((j) => j.position),
    bones: Link[] = [],
    braces: Link[] = [];
  const children = joints.map((): number[] => []);
  const link = (a: number, b: number) => ({ a, b, length: distance(rest[a], rest[b]) });
  for (const [id, { parent }] of joints.entries()) {
    if (parent < 0) continue;
    if (!joints[parent] || parent === id) throw Error('Invalid joint parent.');
    const siblings = children[parent];
    // At most three distance constraints are needed to locate a point in 3D.
    for (let k = 0; k < Math.min(3, siblings.length); k++) braces.push(link(siblings[k], id));
    siblings.push(id);
  }
  // Keep parent-first traversal even for unordered imported skeletons.
  const queue = joints.flatMap(({ parent }, i) => (parent < 0 ? [i] : []));
  for (let i = 0; i < queue.length; i++)
    for (const child of children[queue[i]]) {
      bones.push(link(queue[i], child));
      queue.push(child);
    }
  if (queue.length !== joints.length) throw Error('Cyclic joint hierarchy.');
  return { rest, bones, braces };
}
function relax(points: Vec3[], rest: Vec3[], { a, b, length }: Link, mobility: number[]) {
  const inverseMass = mobility[a] + mobility[b];
  if (!inverseMass) return;
  const p = points[a],
    q = points[b];
  let x = q[0] - p[0],
    y = q[1] - p[1],
    z = q[2] - p[2];
  const d = Math.sqrt(x * x + y * y + z * z);
  let scale = 0;
  if (d > 1e-10) scale = (d - length) / (d * inverseMass);
  else if (length > 0) {
    // Coincident targets, e.g. rotating a segment through 180 degrees.
    x = rest[b][0] - rest[a][0];
    y = rest[b][1] - rest[a][1];
    z = rest[b][2] - rest[a][2];
    scale = -1 / inverseMass;
  }
  const ma = mobility[a] * scale,
    mb = mobility[b] * scale;
  p[0] += x * ma;
  p[1] += y * ma;
  p[2] += z * ma;
  q[0] -= x * mb;
  q[1] -= y * mb;
  q[2] -= z * mb;
}
function project(
  rig: Rig,
  points: Vec3[],
  mobility: number[],
  iterations: number,
  ground = -Infinity,
) {
  const { rest, braces, bones } = rig;
  for (let pass = 0; pass < iterations; pass++) {
    for (const link of braces) relax(points, rest, link, mobility);
    // Sweep both ways to propagate effort up and down long chains.
    for (let j = bones.length - 1; j >= 0; j--) relax(points, rest, bones[j], mobility);
    for (const link of bones) relax(points, rest, link, mobility);
    if (ground !== -Infinity)
      for (let j = 0; j < points.length; j++)
        if (mobility[j] && points[j][1] < ground) points[j][1] = ground;
  }
}
function mobilityOf(rig: Rig, pins: number[]) {
  const mobility = rig.rest.map(() => 1);
  for (const pin of pins) if (rig.rest[pin]) mobility[pin] = 0;
  return mobility;
}

// Warm-start long chains with forward/backward reaching (FABRIK). The
// subsequent position constraints resolve sibling braces and other contacts.
function reachChain(points: Vec3[], goal: Vec3, path: number[], reach: number[]) {
  const pin = path[0],
    tip = path[path.length - 1],
    anchor = points[pin];
  function follow(a: number, b: number) {
    const length = Math.abs(reach[a] - reach[b]),
      d = distance(points[a], points[b]);
    if (d > 1e-9) points[b] = mix(points[a], points[b], length / d);
  }
  for (let pass = 0; pass < 16; pass++) {
    points[tip] = goal;
    for (let i = path.length - 1; i > 0; i--) follow(path[i], path[i - 1]);
    points[pin] = anchor;
    for (let i = 1; i < path.length; i++) follow(path[i - 1], path[i]);
    if (distance(points[tip], goal) < 1e-6) break;
  }
}

// Project a target into the reachable shell of each planted joint.
// A perfectly straight compressed chain needs a deterministic bend seed.
function reachable(rig: Rig, points: Vec3[], id: number, goal: Vec3, mobility: number[]) {
  const graph = points.map((): number[] => []);
  for (const { a, b } of rig.bones) {
    graph[a].push(b);
    graph[b].push(a);
  }
  const queue = [id],
    previous = points.map(() => -1),
    reach = points.map(() => 0),
    longest = points.map(() => 0);
  previous[id] = id;
  for (let i = 0; i < queue.length; i++) {
    const a = queue[i];
    for (const b of graph[a]) {
      if (previous[b] !== -1) continue;
      previous[b] = a;
      queue.push(b);
      const length = distance(rig.rest[a], rig.rest[b]);
      reach[b] = reach[a] + length;
      longest[b] = Math.max(longest[a], length);
    }
  }
  const anchors = queue.filter((i) => !mobility[i]);
  for (const pin of anchors) {
    const base = points[pin],
      d = distance(base, goal),
      span = reach[pin];
    const limit = Math.min(span, Math.max(d, 2 * longest[pin] - span));
    if (d > 1e-9) goal = mix(base, goal, limit / d);
    else if (limit > 0)
      goal = mix(base, points[id], limit / Math.max(distance(base, points[id]), 1e-9));
    if (span < 1e-9) continue;
    if (limit >= span) {
      // Iteration alone converges very slowly at full extension.
      for (let mid = previous[pin]; mid !== id; mid = previous[mid]) {
        if (mobility[mid]) points[mid] = mix(base, goal, 1 - reach[mid] / span);
      }
      continue;
    }
    const tip = d > 1e-9 ? goal : points[id],
      length = distance(base, tip) || 1;
    const x = (tip[0] - base[0]) / length,
      y = (tip[1] - base[1]) / length,
      z = (tip[2] - base[2]) / length;
    const normal: Vec3 = Math.abs(y) < 0.9 ? [-z, 0, x] : [0, z, -y];
    for (let mid = previous[pin]; mid !== id; mid = previous[mid]) {
      if (!mobility[mid]) continue;
      const p = points[mid],
        t = (p[0] - base[0]) * x + (p[1] - base[1]) * y + (p[2] - base[2]) * z;
      if (distance(p, [base[0] + x * t, base[1] + y * t, base[2] + z * t]) > span * 1e-5) continue;
      const amount =
        Math.sqrt(span * span - limit * limit) * 0.5 * Math.sin((Math.PI * reach[mid]) / span);
      for (let axis = 0; axis < 3; axis++) p[axis] += normal[axis] * amount;
    }
    if (anchors.length === 1) {
      const path = [pin];
      while (path[path.length - 1] !== id) path.push(previous[path[path.length - 1]]);
      reachChain(points, goal, path, reach);
    }
  }
  return goal;
}

/** Drag one world-space handle. A grabbed pin can be repositioned, while
 * all other pins retain their starting coordinates. */
export function solvePose(
  joints: Joint[],
  start: Vec3[],
  id: number,
  target: Vec3,
  pins: number[],
): Vec3[] {
  const rig = compile(joints);
  const points = copy(start.length === joints.length ? start : rig.rest);
  if (!points[id] || !target.every(Number.isFinite) || distance(points[id], target) < 1e-10)
    return points;
  const mobility = mobilityOf(rig, pins);
  mobility[id] = 1;
  if (joints[id].parent < 0 && mobility.every(Boolean)) {
    const source = points[id];
    const selected = new Set([id]);
    for (const { a, b } of rig.bones)
      if (selected.has(a)) {
        selected.add(b);
        for (let k = 0; k < 3; k++) points[b][k] += target[k] - source[k];
      }
    points[id] = [...target];
    return points;
  }
  points[id] = reachable(rig, points, id, [...target], mobility);
  mobility[id] = 0;
  project(rig, points, mobility, 30);
  // Pinned contacts take precedence over an impossible handle target.
  mobility[id] = 1;
  project(rig, points, mobility, 24);
  return points;
}

function timeline(rig: Rig, keys: PoseKey[]) {
  const sorted = keys
    .filter((k) => Number.isFinite(k.frame) && k.positions.length === rig.rest.length)
    .sort((a, b) => a.frame - b.frame);
  const unique = sorted.filter((k, i) => k.frame !== sorted[i + 1]?.frame);
  if (!unique.length || unique[0].frame > 0) unique.unshift({ frame: 0, positions: rig.rest });
  return unique;
}
function interval(keys: PoseKey[], frame: number) {
  let lo = 0,
    hi = keys.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid].frame <= frame) lo = mid;
    else hi = mid;
  }
  return { a: keys[lo], b: keys[lo + 1] };
}

// Interpolate bone directions along an arc. A linear blend collapses a
// rotating chain through its origin when two keys point in opposite directions.
function arc(a: Vec3[], b: Vec3[], { a: i, b: j, length }: Link, t: number): Vec3 {
  const u: Vec3 = [0, 0, 0],
    v: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    u[k] = a[j][k] - a[i][k];
    v[k] = b[j][k] - b[i][k];
  }
  const denominator = Math.hypot(...u) * Math.hypot(...v);
  if (denominator < 1e-12) return mix(u, v, t);
  const dot = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / denominator;
  if (dot > 0.99999) return mix(u, v, t);
  if (dot < -0.99999) {
    const [x, y, z] = u;
    const cross: Vec3 = Math.abs(y) < 0.9 * length ? [-z, 0, x] : [0, z, -y];
    const scale = (Math.sin(t * Math.PI) * length) / (Math.hypot(...cross) || 1);
    for (let k = 0; k < 3; k++) u[k] = u[k] * Math.cos(t * Math.PI) + cross[k] * scale;
    return u;
  }
  const angle = Math.acos(dot);
  const w1 = Math.sin((1 - t) * angle) / Math.sin(angle),
    w2 = Math.sin(t * angle) / Math.sin(angle);
  for (let k = 0; k < 3; k++) u[k] = u[k] * w1 + v[k] * w2;
  return u;
}
function guide(rig: Rig, keys: PoseKey[], frame: number) {
  const { a, b } = interval(keys, frame);
  if (!b || frame <= a.frame) return copy(a.positions);
  const t = smooth((frame - a.frame) / (b.frame - a.frame));
  const points = a.positions.map((p, i) => mix(p, b.positions[i], t));
  const mobility = a.positions.map((p, i) => (distance(p, b.positions[i]) < 1e-9 ? 0 : 1));
  for (const link of rig.bones) {
    if (!mobility[link.b]) continue;
    const delta = arc(a.positions, b.positions, link, t);
    for (let k = 0; k < 3; k++) points[link.b][k] = points[link.a][k] + delta[k];
  }
  project(rig, points, mobility, 10);
  return points;
}

/** Sample the authored pose without running the dynamics pass. */
export function samplePose(joints: Joint[], keys: PoseKey[], frame: number): Vec3[] {
  const rig = compile(joints);
  return guide(rig, timeline(rig, keys), frame);
}

function center(points: Vec3[]) {
  const result: Vec3 = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) result[k] += p[k] / points.length;
  return result;
}

function followFlight(
  points: Vec3[],
  start: PoseKey,
  finish: PoseKey,
  time: number,
  { gravity, fps }: MotionSettings,
) {
  const predicted = center(points);
  const t = (time - start.frame) / (finish.frame - start.frame);
  const ballistic = mix(center(start.positions), center(finish.positions), t);
  ballistic[1] += (0.5 * gravity * (time - start.frame) * (finish.frame - time)) / (fps * fps);
  for (const p of points) for (let k = 0; k < 3; k++) p[k] += ballistic[k] - predicted[k];
}

function updateVelocity(
  speed: Vec3[],
  points: Vec3[],
  previous: Vec3[],
  dt: number,
  ground: number,
) {
  for (let i = 0; i < points.length; i++) {
    for (let k = 0; k < 3; k++) speed[i][k] = (points[i][k] - previous[i][k]) / dt;
    if (points[i][1] <= ground + 1e-6) {
      speed[i][0] *= 0.65;
      speed[i][2] *= 0.65;
      speed[i][1] = Math.max(0, speed[i][1]);
    }
  }
}

/** Return world-space poses for frames 0 through end, inclusive. A kinematic
 * guide drives damped particles. Unanchored intervals use a ballistic center
 * of mass while the particles keep their relative inertia. After the final
 * key free bodies fall and pinned bodies settle on their anchors. */
export function simulate(
  joints: Joint[],
  keys: PoseKey[],
  pins: number[],
  end: number,
  settings: MotionSettings,
): Vec3[][] {
  const rig = compile(joints),
    authored = timeline(rig, keys),
    mobility = mobilityOf(rig, pins);
  const fps = Math.max(1, settings.fps),
    steps = Math.ceil(60 / fps),
    dt = 1 / (steps * fps);
  const strength = clamp(settings.strength),
    stiffness = (2 + 16 * clamp(settings.stiffness)) ** 2;
  const damping = Math.exp(-dt * (0.35 + 13 * clamp(settings.damping)));
  const { ground, gravity } = settings;
  const motion = { ...settings, fps };
  const free = mobility.every(Boolean);
  const frames = [guide(rig, authored, 0)];
  // Velocities are centered on the interval between two samples. Damping
  // acts on relative motion so an unpinned body still falls at 1 g.
  const speed = rig.rest.map((): Vec3 => [0, free ? (gravity * dt) / 2 : 0, 0]);
  let current = frames[0],
    lastGuide = current;
  for (let frame = 1; frame <= end; frame++) {
    const target = guide(rig, authored, frame);
    if (!strength) {
      frames.push(target);
      continue;
    }
    for (let step = 1; step <= steps; step++) {
      const time = frame - 1 + step / steps;
      const { a, b } = interval(authored, time);
      if (time === a.frame) {
        // Preserve authored poses exactly, including intentional ground offsets.
        updateVelocity(speed, a.positions, current, dt, ground);
        current = a.positions;
        continue;
      }
      const next =
        step === steps ? target : target.map((p, i) => mix(lastGuide[i], p, step / steps));
      const commanded = free ? center(next) : null,
        actual = free ? center(current) : null;
      const travel = free ? center(speed) : null;
      const points = copy(current);
      for (let i = 0; i < points.length; i++) {
        if (!mobility[i]) {
          points[i] = [...next[i]];
          continue;
        }
        for (let k = 0; k < 3; k++) {
          const offset = actual && commanded ? actual[k] - commanded[k] : 0;
          const velocity = travel?.[k] ?? 0;
          const acceleration =
            (next[i][k] + offset - current[i][k]) * stiffness - (k === 1 ? gravity : 0);
          points[i][k] += (velocity + (speed[i][k] - velocity) * damping + acceleration * dt) * dt;
        }
      }
      // Ease the limbs into the authored shape without flattening the flight path.
      const settle = b
        ? clamp((b.frame - time) / Math.min((b.frame - a.frame) * 0.45, fps * 0.2))
        : 1;
      if (settle < 1)
        for (let i = 0; i < points.length; i++) points[i] = mix(next[i], points[i], smooth(settle));
      if (free && b) followFlight(points, a, b, time, motion);
      project(rig, points, mobility, 9, ground);
      updateVelocity(speed, points, current, dt, ground);
      current = points;
    }
    lastGuide = target;
    if (interval(authored, frame).a.frame === frame) frames.push(target);
    else {
      const result = current.map((p, i) => mix(target[i], p, strength));
      project(rig, result, mobility, 12, ground);
      frames.push(result);
    }
  }
  return frames;
}

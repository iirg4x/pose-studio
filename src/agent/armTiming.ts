import { MathUtils, Vector3 } from 'three';
import type { Clip, PoseSampler } from './poseSampler';
import { boneTiming, type BoneSample, type MotionProfile } from './boneTiming';

export type ArmProfile = 'heldRun' | 'transition';
type Side = 'l' | 'r';
type Issue = {
  kind: 'timing';
  id: string;
  control: string;
  frame: number;
  rule: 'locked' | 'whip' | 'snap' | 'noEaseIn' | 'noEaseOut' | 'fastTurn' | 'seam';
  measured: number;
  limit: number;
  unit: 'deg' | 'deg/s' | 'deg/s²' | 's' | 'ratio';
};
const deg = MathUtils.radToDeg;
const round = (x: number) => +x.toFixed(5);

/** Shoulder-local upper-arm directions. A bank, root turn or camera move alone
 * must not count as elbow articulation. Both sides use outward-positive X. */
export function armDirections(
  left: Vector3,
  right: Vector3,
  up: Vector3,
  elbowL: Vector3,
  elbowR: Vector3,
) {
  const x = left.clone().sub(right).normalize();
  const z = x.clone().cross(up).normalize();
  const y = z.clone().cross(x);
  if (x.lengthSq() < 0.99 || z.lengthSq() < 0.99) throw Error('Degenerate shoulder frame.');
  function arm(start: Vector3, end: Vector3, sign: number) {
    const d = end.clone().sub(start).normalize();
    if (d.lengthSq() < 0.99) throw Error('Missing elbow direction.');
    return new Vector3(sign * d.dot(x), d.dot(y), d.dot(z));
  }
  return { l: arm(left, elbowL, 1), r: arm(right, elbowR, -1) };
}

/** Source is a uniformly spaced series of solved unit directions, including
 * both ends. Take all derivatives in seconds. Evaluate a moving window, so
 * a subframe IK sample and a dropped display key are comparable. */
export function armTiming(
  source: Vector3[],
  hz: number,
  side: Side,
  profile: ArmProfile,
  frameStep = 1,
  start = 0,
) {
  if (!['heldRun', 'transition'].includes(profile)) throw Error('Unknown arm timing profile.');
  if (
    !(hz > 0 && Number.isFinite(hz)) ||
    source.length < 4 ||
    source.some((v) => !(Math.abs(v.lengthSq() - 1) < 0.0001))
  )
    throw Error('Expected at least four solved arm directions.');
  const cyclic = profile === 'heldRun';
  const n = source.length - (cyclic ? 1 : 0);
  const track = source.slice(0, n);
  const failures: Issue[] = [];
  const flag = (
    rule: Issue['rule'],
    i: number,
    measured: number,
    limit: number,
    unit: Issue['unit'],
  ) => {
    const index = cyclic ? ((i % n) + n) % n : i;
    failures.push({
      kind: 'timing',
      id: 'lowerarm_' + side,
      control: 'elbow_' + side,
      frame: round(start + index * frameStep),
      rule,
      measured: round(measured),
      limit,
      unit,
    });
  };
  const seam = deg(source[0].angleTo(source.at(-1)!));
  if (cyclic && seam > 1.0) flag('seam', 0, seam, 1, 'deg');
  const at = (i: number) => track[cyclic ? (i + n) % n : MathUtils.clamp(i, 0, n - 1)];
  const stride = Math.max(1, Math.min(Math.round(hz / 30), Math.floor((n - 1) / 3)));
  const dt = stride / hz;
  const velocity = (i: number) =>
    at(i + stride)
      .clone()
      .sub(at(i))
      .divideScalar(dt);
  let peak = 0,
    accel = 0,
    fastest = 0,
    sharpest = 0;
  for (let i = 0; i < n; i++) {
    if (!cyclic && i + stride >= n) break;
    const speed = deg(at(i).angleTo(at(i + stride))) / dt;
    if (speed > peak) {
      peak = speed;
      fastest = i;
    }
    if (i < stride && !cyclic) continue;
    const v = velocity(i),
      before = velocity(i - stride);
    // Tangential acceleration excludes the normal curvature of a circular arc.
    const a = deg(v.sub(before).projectOnPlane(at(i)).length()) / dt;
    if (a > accel) {
      accel = a;
      sharpest = i;
    }
  }
  const speedLimit = cyclic ? 195 : 300,
    accelLimit = cyclic ? 3200 : 4800;
  if (peak > speedLimit) flag('whip', fastest, peak, speedLimit, 'deg/s');
  if (accel > accelLimit) flag('snap', sharpest, accel, accelLimit, 'deg/s²');
  // In a run, measure flare against the actual shoulder line. During a
  // one-way change of pose, use its dominant arc, including lifts in depth.
  let axis = new Vector3(1, 0, 0);
  if (!cyclic) {
    const anchor = track[0];
    const far = track.reduce((a, b) => (anchor.dot(a) < anchor.dot(b) ? a : b));
    const near = track.reduce((a, b) => (far.dot(a) < far.dot(b) ? a : b));
    axis = far.clone().sub(near).normalize();
  }
  const values = track.map((d) => deg(Math.asin(MathUtils.clamp(axis.dot(d), -1, 1))));
  let low = 0,
    high = 0;
  values.forEach((v, i) => {
    if (v < values[low]) low = i;
    if (v > values[high]) high = i;
  });
  const range = values[high] - values[low];
  const floor = cyclic ? 4.5 : 3;
  if (range < floor) flag('locked', low, range, floor, 'deg');
  const sweeps: { start: number; seconds: number; entry: number; exit: number }[] = [];
  function check(a: number, b: number) {
    const v = (i: number) => values[i % n];
    const arc = Math.abs(v(b) - v(a));
    if (arc < floor) return;
    // Ignore genuine rests outside a stroke, but retain small changes near a turn.
    const epsilon = Math.min(0.035, arc * 0.002);
    const from = v(a),
      to = v(b);
    while (b - a > 1 && Math.abs(v(a + 1) - from) < epsilon) a++;
    while (b - a > 1 && Math.abs(v(b - 1) - to) < epsilon) b--;
    const duration = (b - a) / hz;
    const limit = cyclic ? 0.135 : 0.12;
    if (duration < limit) {
      flag('fastTurn', a, duration, limit, 's');
      return;
    }
    const width = Math.max(1, Math.round((b - a) * 0.15));
    const mean = arc / (b - a);
    const entry = Math.abs(v(a + width) - v(a)) / (width * mean);
    const exit = Math.abs(v(b) - v(b - width)) / (width * mean);
    sweeps.push({
      start: round(start + (a % n) * frameStep),
      seconds: round(duration),
      entry: round(entry),
      exit: round(exit),
    });
    if (entry > 0.82) flag('noEaseIn', a, entry, 0.82, 'ratio');
    if (exit > 0.82) flag('noEaseOut', b, exit, 0.82, 'ratio');
  }
  const first = Math.min(low, high),
    last = Math.max(low, high);
  check(first, last);
  if (cyclic) check(last, first + n);
  return {
    side,
    rangeDeg: round(range),
    maxSpeed: round(peak),
    maxAcceleration: round(accel),
    sweeps,
    failures,
  };
}

export function inspectMotionTiming(sampler: PoseSampler, clip: Clip, profile: MotionProfile) {
  if (!['run', 'heldRun', 'transition'].includes(profile)) throw Error('Unknown timing profile.');
  const p = clip.project;
  if (p.editing !== 'body') throw Error('Motion timing requires a full body.');
  const loop = profile !== 'transition' && p.loop?.enabled ? p.loop : undefined;
  const start = loop?.start ?? 0,
    end = loop?.end ?? p.end;
  const count = Math.max(1, Math.ceil(((end - start) * Math.max(120, p.fps)) / p.fps));
  if (count < 3) throw Error('Arm timing needs a motion interval.');
  const step = (end - start) / count;
  const tracks = new Map<string, BoneSample[]>();
  for (const name of sampler.rig.bones.keys()) tracks.set(name, []);
  const l: Vector3[] = [],
    r: Vector3[] = [];
  const at = (name: string) => sampler.rig.position(name).clone();
  for (let i = 0; i <= count; i++) {
    sampler.solve(clip, i === count ? end : start + i * step);
    for (const [name, bone] of sampler.rig.bones) {
      tracks.get(name)!.push({ q: bone.quaternion.clone().normalize(), p: bone.position.clone() });
    }
    if (profile === 'run') continue;
    const pair = armDirections(
      at('upperarm_l'),
      at('upperarm_r'),
      at('spine_05').sub(at('pelvis')),
      at('lowerarm_l'),
      at('lowerarm_r'),
    );
    l.push(pair.l);
    r.push(pair.r);
  }
  const hz = p.fps / step;
  const arms =
    profile === 'run'
      ? []
      : [armTiming(l, hz, 'l', profile, step, start), armTiming(r, hz, 'r', profile, step, start)];
  const bones = [...tracks].map(([name, data]) => boneTiming(name, data, hz, profile, step, start));
  return {
    profile,
    samples: count + 1,
    arms,
    bones,
    failures: [...arms.flatMap((a) => a.failures), ...bones.flatMap((b) => b.failures)],
  };
}

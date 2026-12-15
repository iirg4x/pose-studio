import { MathUtils, Quaternion, Vector3 } from 'three';

import type { Project } from '../core/model';
export type MotionProfile = NonNullable<Project['motionProfile']>;
export type BoneSample = { q: Quaternion; p: Vector3 };
type Unit = 'deg' | 'deg/s' | 'deg/s²' | 'm' | 'm/s' | 'm/s²' | 'ratio' | 's';
type Finding = {
  kind: 'timing';
  id: string;
  frame: number;
  rule: 'snap' | 'whip' | 'pop' | 'locked' | 'noEaseIn' | 'noEaseOut' | 'fastTurn' | 'seam';
  measured: number;
  limit: number;
  unit: Unit;
};
const nice = (x: number) => Number(x.toFixed(6));
const arc = (a: Quaternion, b: Quaternion) => {
  // Use the shortest representative; a quaternion sign change isn't motion.
  const q = b.clone().multiply(a.clone().invert()).normalize();
  if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
  const v = new Vector3(q.x, q.y, q.z),
    d = v.length();
  return d < 1e-10
    ? v.setScalar(0)
    : v.multiplyScalar(MathUtils.radToDeg(2 * Math.atan2(d, q.w)) / d);
};
/** The largest excursion gives a signed displacement, independent of axes
 * and rotation order. Evaluate the actual changes of direction, not key density. */
function chord(path: Vector3[]) {
  let first = 0,
    last = 0;
  const far = (i: number) => {
    let best = 0,
      distance = -1;
    path.forEach((v, j) => {
      const d = path[i].distanceToSquared(v);
      if (d > distance) {
        distance = d;
        best = j;
      }
    });
    return best;
  };
  last = far(0);
  first = far(last);
  last = far(first);
  const axis = path[last].clone().sub(path[first]);
  const span = axis.length();
  axis.normalize();
  return { range: span, values: path.map((v) => axis.dot(v)) };
}
/** Local joint movement in seconds. Rigid followers, planted toes, facial helpers
 * and a steady head are allowed to be still. A moving child is still tested. */
export function boneTiming(
  id: string,
  track: BoneSample[],
  hz: number,
  profile: MotionProfile,
  frameStep = 1,
  start = 0,
) {
  if (track.length < 4 || !(Number.isFinite(hz) && hz > 0))
    throw Error('Invalid timing sample rate or length.');
  const loop = profile !== 'transition';
  const n = track.length - (loop ? 1 : 0);
  const failures: Finding[] = [];
  const flag = (rule: Finding['rule'], i: number, measured: number, limit: number, unit: Unit) => {
    failures.push({
      kind: 'timing',
      id,
      frame: nice(start + frameStep * (loop ? (i + n) % n : i)),
      rule,
      measured: nice(measured),
      limit,
      unit,
    });
  };
  const helper = /^ik_|^VB |^weapon_|^interaction/.test(id);
  const lower = /^(calf|thigh|foot|ball|ik_foot)_/.test(id);
  const arm = /^(upperarm|lowerarm|hand|ik_hand)_/.test(id);
  const core = /^(pelvis|spine_|neck_|head|clavicle_)/.test(id);
  const planted = /^(foot|ball|ik_foot)_/.test(id);
  const first = track[0],
    end = track.at(-1)!;
  const seamAngle = MathUtils.radToDeg(first.q.angleTo(end.q)),
    seamDistance = first.p.distanceTo(end.p);
  if (loop && seamAngle > 1) flag('seam', 0, seamAngle, 1, 'deg');
  if (loop && id !== 'root' && seamDistance > 0.006) flag('seam', 0, seamDistance, 0.006, 'm');
  const step = Math.max(1, Math.min(Math.round(hz / 30), Math.floor((n - 1) / 3))),
    dt = step / hz;
  let peak = 0,
    accel = 0,
    linear = 0,
    change = 0,
    fast = 0,
    sharp = 0,
    travel = 0,
    pop = 0;
  const angles = [new Vector3()];
  const get = (i: number) => track[loop ? (i + n) % n : MathUtils.clamp(i, 0, n - 1)];
  for (let i = 0; i < n; i++) {
    const current = get(i);
    if (i) angles.push(angles[i - 1].clone().add(arc(get(i - 1).q, current.q)));
    if (!loop && i + step >= n) continue;
    const after = get(i + step);
    const v = arc(current.q, after.q).divideScalar(dt),
      p = after.p.clone().sub(current.p).divideScalar(dt);
    if (v.length() > peak) {
      fast = i;
      peak = v.length();
    }
    if (p.length() > linear) {
      travel = i;
      linear = p.length();
    }
    if (!loop && i < step) continue;
    const before = get(i - step);
    const a = v.sub(arc(before.q, current.q).divideScalar(dt)).length() / dt;
    const jerk = p.sub(current.p.clone().sub(before.p).divideScalar(dt)).length() / dt;
    if (a > accel) {
      sharp = i;
      accel = a;
    }
    if (jerk > change) {
      pop = i;
      change = jerk;
    }
  }
  const fastLimb = lower || helper || (profile === 'run' && arm);
  const maxSpeed = fastLimb ? 1200 : core ? 450 : 720;
  const maxAccel = fastLimb ? 26000 : core ? 6500 : 12500;
  const maxLinear = helper ? 15 : id === 'root' ? 24 : 9;
  const maxChange = helper ? 300 : id === 'root' ? 220 : 155;
  if (peak > maxSpeed) flag('whip', fast, peak, maxSpeed, 'deg/s');
  if (accel > maxAccel) flag('snap', sharp, accel, maxAccel, 'deg/s²');
  if (linear > maxLinear) flag('pop', travel, linear, maxLinear, 'm/s');
  if (change > maxChange) flag('pop', pop, change, maxChange, 'm/s²');
  const { range, values } = chord(angles);
  const movement = chord(track.slice(0, n).map((v) => v.p));
  const minRun = /^(thigh|calf)_([lr])$/.test(id)
    ? 18
    : /^foot_[lr]$/.test(id)
      ? 7
      : /^(upperarm|lowerarm)_[lr]$/.test(id)
        ? 2
        : /^(pelvis|clavicle_[lr])$/.test(id)
          ? 1.5
          : /^spine_0[1-5]$/.test(id)
            ? 0.35
            : 0;
  if (loop && range < minRun) flag('locked', 0, range, minRun, 'deg');
  // Detect straight ramps and instant reversal on coherent excursions. A
  // contact brake is a valid reason to stop a foot; it still obeys peak limits.
  function strokes(data: number[], range: number, minimum: number) {
    if (range < minimum || planted || helper) return;
    let bottom = 0,
      top = 0;
    data.forEach((v, i) => {
      if (v < data[bottom]) bottom = i;
      if (v > data[top]) top = i;
    });
    const idx = (i: number) => data[i % n];
    const test = (a: number, b: number) => {
      const from = idx(a),
        to = idx(b),
        span = Math.abs(to - from);
      if (span < minimum) return;
      // Trim only genuine holds. Quantisation and a foot plant can leave a
      // constant plateau between winding up and starting the next stroke.
      const tol = span * 0.0001;
      while (b - a > 1 && Math.abs(idx(a + 1) - from) < tol) a++;
      while (b - a > 1 && Math.abs(idx(b - 1) - to) < tol) b--;
      const duration = (b - a) / hz;
      const minTime = lower ? 0.075 : 0.105;
      if (duration < minTime) {
        flag('fastTurn', a, duration, minTime, 's');
        return;
      }
      let distance = 0;
      for (let i = a; i < b; i++) distance += Math.abs(idx(i + 1) - idx(i));
      if (distance > span * 1.15 || b - a < 6) return;
      // Compare the first and last instants with the moving stroke's
      // speed. A long hold or a second weight transfer in the same turn
      // makes total distance / total time an unreliable cruise speed.
      const k = Math.max(1, Math.min(Math.round((b - a) * 0.08), Math.round(hz / 90)));
      const speeds: number[] = [];
      for (let i = a; i <= b - k; i++) speeds.push(Math.abs(idx(i + k) - idx(i)) / k);
      const ordered = speeds.slice().sort((x, y) => x - y);
      const cruise = Math.max(span / (b - a), ordered[Math.floor(0.8 * (ordered.length - 1))]);
      const begin = speeds[0] / cruise;
      const finish = speeds.at(-1)! / cruise;
      if (begin > 0.86) flag('noEaseIn', a, begin, 0.86, 'ratio');
      if (finish > 0.86) flag('noEaseOut', b, finish, 0.86, 'ratio');
    };
    const a = Math.min(top, bottom),
      b = Math.max(top, bottom);
    test(a, b);
    if (loop) test(b, a + n);
  }
  strokes(values, range, lower ? 22 : core ? 5 : 8);
  strokes(movement.values, movement.range, 0.025);
  return {
    id,
    rangeDeg: nice(range),
    travelM: nice(movement.range),
    maxSpeed: nice(peak),
    maxAcceleration: nice(accel),
    maxSpeedM: nice(linear),
    maxAccelerationM: nice(change),
    failures,
  };
}

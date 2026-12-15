import { MathUtils, Vector3 } from 'three';
import { flat, footprint, type SoleGoal } from './bodyAuthoring';
import { range, sides, type Contact, type Side } from './physicalModel';
import type { Staircase } from './treads';
import { arc, smooth } from './worldTracks';

const { clamp } = MathUtils;
const ease = (u: number) => smooth(clamp(u, 0, 1));
export const signOf = (side: Side) => (side === 'l' ? 1 : -1);
export interface StairOptions {
  steps: number;
  lead?: Side;
  riseM?: number;
  runM?: number;
  widthM?: number;
  clearanceM?: number;
}
export const stairRanges = {
  steps: [1, 16],
  riseM: [0.1, 0.195],
  runM: [0.285, 0.41],
  widthM: [0.68, 2.4],
  clearanceM: [0.026, 0.085],
  secondsPerStep: [0.53, 0.93],
  minimumFps: 24,
} as const;
interface Flight {
  side: Side;
  origin: Vector3;
  target: Vector3;
  tread: number;
  lift: number;
  land: number;
  opening: boolean;
  joining: boolean;
}

export function stairPlan(options: StairOptions, fps: number, end: number, floor: number) {
  const lead = options.lead ?? 'r',
    other = lead === 'l' ? 'r' : 'l';
  if (!Number.isInteger(options.steps) || !sides.includes(lead))
    throw Error('Choose a whole number of stairs and lead l or r.');
  const count = range(options.steps, 'stairs', ...stairRanges.steps);
  const riseM = range(options.riseM ?? 0.165, 'stair rise', ...stairRanges.riseM);
  const runM = range(options.runM ?? 0.33, 'tread depth', ...stairRanges.runM);
  const widthM = range(options.widthM ?? 1.05, 'stair width', ...stairRanges.widthM);
  const clearance = range(
    options.clearanceM ?? 0.045,
    'stair clearance',
    ...stairRanges.clearanceM,
  );
  const period = end / (count + 3);
  if (
    fps < stairRanges.minimumFps ||
    period / fps < stairRanges.secondsPerStep[0] ||
    period / fps > stairRanges.secondsPerStep[1]
  )
    throw Error(
      'Use at least 24 fps and end near ' +
        Math.round((count + 3) * 0.65 * fps) +
        ' frames for this climb.',
    );
  const startZ = 0.265;
  const stairs: Staircase = {
    prop: 'prop:staircase',
    count,
    riseM,
    runM,
    widthM,
    startZ,
    landingM: 0.85,
  };
  const initial = { l: footprint('l', floor, 0.105), r: footprint('r', floor, 0.105) };
  initial[lead].z -= 0.03;
  const marks = { ...initial };
  const flights: Flight[] = [];
  const contacts: Contact[] = [];
  const from = { l: 0, r: 0 };
  const plant = (side: Side, to: number) =>
    contacts.push({
      effector: side === 'l' ? 'foot_l' : 'foot_r',
      from: from[side],
      to,
      patch: 'roll',
      target: marks[side].toArray(),
      yawDeg: 0,
    });
  for (let i = 0; i <= count; i++) {
    const side = i % 2 ? other : lead;
    const tread = Math.min(count, i + 1);
    const opening = i === 0,
      joining = i === count;
    const land = Math.round(period * (i + 1.94 + (joining ? 0.04 : 0)));
    const lift = opening
      ? Math.round(period * 1.12)
      : flights[i - 1].land + Math.round(period * (joining ? 0.215 : 0.235));
    const z =
      startZ +
      (tread - 1) * runM +
      runM * 0.5 -
      0.021 +
      (joining ? 0.112 : tread === count ? 0.032 : 0);
    const target = footprint(side, floor + tread * riseM, tread === count ? 0.098 : 0.089, z);
    plant(side, lift);
    flights.push({ side, tread, opening, joining, lift, land, target, origin: marks[side] });
    from[side] = land;
    marks[side] = target;
  }
  for (const side of sides) plant(side, end);
  const first = flights[0],
    last = flights.at(-1)!;
  // The calcaneus starts to peel before toe release. Keep the ball in
  // place throughout that interval, then uncurl it as the heel rises.
  function foot(side: Side, f: number): SoleGoal {
    let mark = initial[side];
    for (const step of flights) {
      if (step.side !== side) continue;
      const { lift, land, opening, joining, target, origin } = step;
      if (f >= land) {
        mark = target;
        continue;
      }
      const peel = (f - lift) / period;
      const peak = opening ? 13 : 34;
      const start = opening ? -0.27 : -0.36;
      const heel = peak * ease((peel - start) / (0.18 - start));
      if (f <= lift) return { ...flat(mark), pitch: heel, roll: true, toePitch: -heel };
      const u = (f - lift) / (land - lift);
      const two = !opening && !joining;
      // Raise the forefoot before it reaches the first riser. Use C2
      // curves through release and landing so faster sampling does not
      // reveal an artificial impulse at the change of support.
      const startReach = two ? 0.2 : opening ? 0.12 : 0.195;
      const progress =
        ease((u - startReach) / (1 - startReach)) -
        (two ? 0.027 : 0.041) * arc(clamp(u / 0.736, 0, 1));
      const heading = origin.clone().lerp(target, progress);
      heading.x += signOf(side) * 0.014 * arc(u);
      const dy = target.y - origin.y;
      const rise = ease(u / (two ? 0.748 : opening ? 0.606 : 0.523));
      const extra =
        clearance * arc(u < 0.625 ? (0.5 * u) / 0.625 : 0.5 + ((u - 0.625) * 0.5) / 0.375);
      heading.y = origin.y + dy * rise + extra;
      const pitch = heel * (1 - ease((u - 0.165) / 0.835));
      return {
        ...flat(heading),
        pitch,
        roll: true,
        toePitch: -pitch * (1 - ease(u / 0.46)),
        kneeOffset: -0.035 * arc(u),
        swingYaw: signOf(side) * 1.4 * arc(u),
      };
    }
    return { ...flat(mark), roll: true, toePitch: 0 };
  }

  const rest = (a: Vector3, b: Vector3) =>
    a
      .clone()
      .lerp(b, 0.5)
      .add(new Vector3(0, 0, -0.047));
  const start = rest(initial.l, initial.r),
    finish = rest(marks.l, marks.r);
  const bearing = (mark: Vector3, z: number) =>
    mark.clone().add(new Vector3(-Math.sign(mark.x) * 0.003, 0, z));
  function pressure(f: number) {
    let support = initial[other];
    let at = first.lift;
    let point = bearing(support, -0.043);
    if (f <= at) {
      // Move pressure briefly toward the free limb to accelerate the
      // mass away from it, then give the stance foot the whole load.
      const p = start.clone().lerp(point, ease((f - at + 0.65 * period) / (0.61 * period)));
      const windup = arc(clamp((f - at + period) / (0.65 * period), 0, 1));
      p.x += signOf(lead) * 0.047 * windup;
      p.z -= 0.04 * windup;
      return p;
    }
    for (let i = 0; i < flights.length; i++) {
      const q = flights[i];
      const next = flights[i + 1];
      const leave = bearing(support, q.joining ? 0.01 : 0.085);
      if (f <= q.land) return point.lerp(leave, ease((f - at) / (q.land - at)));
      point = next ? bearing(q.target, -0.018) : finish.clone();
      at = next?.lift ?? q.land + 0.56 * period;
      if (f <= at) return leave.lerp(point, ease((f - q.land) / (at - q.land)));
      support = q.target;
    }
    return finish.clone();
  }
  function height(f: number) {
    let y = 0;
    for (const q of flights) {
      // The trailing foot must unweight before the last rise pulls it
      // up. The torso continues onto the landing as the feet join.
      if (!q.joining)
        y += riseM * ease(((f - q.land) / period + (q.tread === count ? 0.11 : 0.19)) / 1.22);
    }
    return y;
  }
  return {
    contacts,
    stairs,
    flights,
    period,
    foot,
    pressure,
    height,
    lead,
    first,
    last,
    clearance,
  };
}
export type Climb = ReturnType<typeof stairPlan>;

import { MathUtils, Vector3 } from 'three';
import { fitPath } from './gaitFit';

const { smoothstep, lerp } = MathUtils;

/** Offsets of the same skinned boot vertices from the ankle at two times.
 * Find the translation which leaves the low material points stationary.
 * As the shoe rolls the active patch can move from heel to ball to toe. */
type Surface = Pick<SoleFrame, 'skin' | 'low'>;
export function pivotStep(a: Surface, b: Surface) {
  const delta = new Vector3();
  let weight = 0;
  for (let j = 0; j < a.skin.length; j++) {
    const p = a.skin[j],
      q = b.skin[j];
    const w = Math.exp(-(p.y - a.low + (q.y - b.low)) / 0.0016);
    delta.addScaledVector(p, w).addScaledVector(q, -w);
    weight += w;
  }
  if (!weight) throw Error('Lost the rolling contact patch.');
  return delta.divideScalar(weight).setY(a.low - b.low);
}

export interface SoleFrame {
  // Persist vertex order, including while changing support patches.
  skin: Vector3[];
  low: number;
  flat: number;
  planted: boolean;
  nominal: Vector3;
  ankle: Vector3;
  clearance: number;
}

/** Give a full-length cycle an identical neighbourhood on each side of
 * the seam. Fit the periodic part of a signal after removing its travel. */
export function fitSeries(
  goals: number[],
  max: number[],
  hz: number,
  seconds: number,
  locks: boolean[] | undefined,
  jerk: number,
  cycle: boolean,
) {
  if (!cycle) return fitPath(goals, max, hz, seconds, locks, jerk);
  const n = goals.length - 1,
    pad = Math.max(n, Math.ceil(0.8 * hz));
  const travel = goals[n] - goals[0];
  const wrap = <T>(a: T[]) =>
    Array.from({ length: n + 2 * pad }, (_, i) => a[MathUtils.euclideanModulo(i - pad, n)]);
  const bases = (a: number[]) => wrap(a.map((y, i) => y - (i * travel) / n));
  const result = fitPath(bases(goals), bases(max), hz, seconds, locks && wrap(locks), jerk);
  return goals.map((_, i) => result[pad + (i % n)] + (i * travel) / n);
}

/** Register the flat part of each stance to the source ankle, then roll
 * out to both contact boundaries. Spread the difference in reach over
 * the airborne interval. Never interpolate through a planted heel. */
export function registerBoot(rows: SoleFrame[], hz: number, cycle: boolean) {
  const n = rows.length - 1;
  if (cycle && rows[0].planted !== rows[n].planted) throw Error('Incomplete contact at loop seam.');
  const count = cycle ? n : n + 1;
  let order = Array.from({ length: count }, (_, i) => i);
  if (cycle && rows[0].planted) {
    const flight = order.find((i) => !rows[i].planted);
    if (flight === undefined) throw Error('A translated walk needs a swing on each side.');
    order = order.slice(flight).concat(order.slice(0, flight));
  }
  const correct: (Vector3 | undefined)[] = new Array(count);
  const support: number[] = [];
  for (let i = 0; i < count; ) {
    if (!rows[order[i]].planted) {
      i++;
      continue;
    }
    const start = i;
    let mid = i;
    while (i < count && rows[order[i]].planted) {
      if (rows[order[i]].flat < rows[order[mid]].flat) mid = i;
      support.push(order[i++]);
    }
    correct[order[mid]] = new Vector3();
    for (const sign of [-1, 1]) {
      for (let j = mid + sign; j >= start && j < i; j += sign) {
        const a = order[j - sign],
          b = order[j];
        const step = rows[b].nominal.clone().sub(rows[a].nominal);
        if (cycle && Math.abs(b - a) > 1)
          step.addScaledVector(rows[n].nominal, sign).addScaledVector(rows[0].nominal, -sign);
        correct[b] = correct[a]!.clone().add(pivotStep(rows[a], rows[b])).sub(step).setY(0);
      }
    }
  }
  support.sort((a, b) => a - b);
  if (!support.length) throw Error('Character walking needs declared foot contacts on both sides.');
  const byIndex = (i: number) => correct[MathUtils.euclideanModulo(i, count)]!;
  let prev = cycle ? support.at(-1)! - count : support[0];
  for (const next of [...support, cycle ? support[0] + count : count]) {
    const a = byIndex(prev),
      b = next === count && !cycle ? a : byIndex(next);
    for (let i = prev + 1; i < next; i++)
      correct[MathUtils.euclideanModulo(i, count)] = a.clone().lerp(b, smoothstep(i, prev, next));
    prev = next;
  }
  for (let i = 0; i < support[0] && !cycle; i++) correct[i] = byIndex(support[0]);
  const locked = rows.map((r) => r.planted);
  for (const axis of ['x', 'z'] as const) {
    const goals = rows.map((r, i) => r.nominal[axis] + byIndex(i)[axis]);
    const fit = fitSeries(
      goals,
      rows.map(() => Infinity),
      hz,
      0.026,
      locked,
      0.016,
      cycle,
    );
    for (const [i, r] of rows.entries()) r.ankle[axis] = r.planted ? goals[i] : fit[i];
  }
}

/** Invert the two-link reach before solving IK. The minimum gap depends
 * on the deformed skin at this sample, not the bind-pose ankle height. */
export interface LegFrame extends SoleFrame {
  hip: Vector3;
  pole: Vector3;
  flex: number;
}
export interface LegSize {
  thigh: number;
  shank: number;
}

export function vertical(r: LegFrame, size: LegSize, bend: number) {
  const dx = r.ankle.x - r.hip.x,
    dz = r.ankle.z - r.hip.z;
  const { thigh: a, shank: b } = size;
  const squared = a * a + b * b + 2 * a * b * Math.cos(bend) - dx * dx - dz * dz;
  if (squared <= 0) throw Error('The target leg cannot reach this stride. Reduce the step length.');
  return Math.sqrt(squared);
}

export function liftBoot(
  rows: LegFrame[],
  size: LegSize,
  heights: number[],
  floor: number,
  hz: number,
  cycle: boolean,
  short: boolean,
) {
  const locks = rows.map((r) => r.planted);
  const min = rows.map((r, i) => {
    const hip = heights[i] + r.hip.y;
    // Near full extension a small ankle displacement can whip the
    // knee across the line of support. Keep a flexion reserve and
    // blend into the ordinary swing before the heel comes down.
    const bend = Math.min(0.15, 0.8 * r.flex);
    const reserve = bend < 0.108 ? 0.09 + Math.max(0, bend - 0.072) ** 2 / 0.072 : bend;
    const reach = hip - vertical(r, size, reserve);
    return Math.max(floor - r.low + Math.min(0.011, 0.8 * r.clearance), reach);
  });
  const goals = rows.map((r, i) => {
    const base = floor - r.low;
    if (r.planted) return -base;
    const follow = heights[i] + r.hip.y - vertical(r, size, r.flex);
    return -Math.max(min[i], lerp(base + r.clearance, follow, short ? 0.7 : 0.76));
  });
  const fit = fitSeries(
    goals,
    min.map((y, i) => (locks[i] ? Infinity : -y)),
    hz,
    short ? 0.028 : 0.021,
    locks,
    short ? 0.02 : 0.013,
    cycle,
  );
  for (const [i, r] of rows.entries())
    r.ankle.y = r.planted ? floor - r.low : Math.max(min[i], -fit[i]);
}

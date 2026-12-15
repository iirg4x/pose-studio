import { MathUtils } from 'three';
import { swingSole, type SoleGoal, type Staging } from './bodyAuthoring';
import { fitPath } from './gaitFit';
import { lowSole } from './soleCrossing';
import type { Shoes } from './contactGeometry';
import type { PoseSampler } from './poseSampler';
import type { Route } from './overgroundFeet';
import { range, shape, type Side, type Obstacle } from './physicalModel';
import { StepCountError, overgroundRanges, type Rhythm } from './walkRhythm';
import { smooth } from './worldTracks';

export interface StepOver {
  /** Height above the ground and depth along +Z, in metres. */
  heightM: number;
  atM?: number;
  depthM?: number;
  marginM?: number;
}
export type LowBox = Extract<Obstacle, { min: unknown }>;
export interface Crossing {
  box: LowBox;
  leading: Side;
  index: number;
  atM: number;
  marginM: number;
}
const { clamp } = MathUtils;
const gate = (t: number) => smooth(clamp(t, 0, 1));
const factor = (i: number, n: number) =>
  i === 0 ? 0.85 : i === n - 2 ? 0.75 : i === n - 1 ? 0 : 1;
const interval = (i: number) => (i === 0 ? 1.595 : i === 1 ? 1.075 : 1);

// Find two marks that straddle the beam, distribute the remaining
// distance over the approach and recovery, then stretch both swings.
// The total duration, destination, starting side and rests stay fixed.
export function crossingMarks(
  input: StepOver,
  rhythm: Rhythm,
  lead: Side,
  fps: number,
  floor: number,
  travel: number,
): Crossing {
  shape(input, ['atM', 'heightM', 'depthM', 'marginM']);
  const bounds = overgroundRanges.stepOver;
  const height = range(input.heightM, 'stepOver.heightM', ...bounds.heightM);
  const depth = range(input.depthM ?? 0.065, 'stepOver.depthM', ...bounds.depthM);
  const marginM = range(input.marginM ?? 0.04, 'stepOver.marginM', ...bounds.marginM);
  if (input.atM !== undefined) range(input.atM, 'stepOver.atM', 0, travel);
  const marks = rhythm.padded;
  const n = marks.length;
  if (n < 5)
    throw new StepCountError('Leave at least five landings to approach, cross and recover.');
  const ideal = clamp(0.635 + 0.74 * depth + 0.24 * height, 0.65, 0.758);
  const start = rhythm.originZ;
  const time = marks.at(-1)!.land;
  let best:
    | { cost: number; index: number; at: number; timing: number[]; lengths: number[] }
    | undefined;
  for (let j = 1; j <= n - 4; j++) {
    const before = marks.slice(0, j).reduce((t, p) => t + p.length, 0);
    const after = travel - before - marks[j].length;
    const gap0 = Math.max(0.59, depth + 0.49);
    for (const gap of [ideal, ideal - 0.038, ideal + 0.033, ideal - 0.079, ideal + 0.058]) {
      if (gap < gap0 || gap > 0.813) continue;
      const at = input.atM ?? start + before + 0.492 * gap;
      const pre = at - start - 0.492 * gap,
        post = travel - pre - gap;
      if (pre <= 0 || post <= 0) continue;
      const lengths = marks.map((q, i) =>
        i === j ? gap : q.length * (i < j ? pre / before : post / after),
      );
      if (
        lengths.some((d, i) => {
          const v = factor(i, n);
          const [lo, hi] = overgroundRanges.stepLengthM;
          return v && (d / v < lo - 1e-8 || d / v > hi + 1e-8);
        })
      )
        continue;
      const effort = 0.14 + height * 0.97;
      const weights = marks.map((m, i) => {
        const length = m.length > 0 ? Math.sqrt(lengths[i] / m.length) : 1;
        const scale =
          i === j ? 1 : i === j + 1 ? 0.87 : i === j - 1 ? 0.36 : i === j + 2 ? 0.16 : 0;
        return m.span * length * (1 + effort * scale);
      });
      const sum = weights.reduce((a, b) => a + b, 0);
      let cumulative = 0;
      const timing = weights.map((w) => Math.round((time * (cumulative += w)) / sum));
      const spans = timing.map((land, i) => land - (timing[i - 1] ?? 0));
      if (
        spans.some((span, i) => {
          const [lo, hi] = overgroundRanges.stepSeconds;
          const seconds = span / fps / interval(i);
          return span < 5 || seconds < lo - 0.5 / fps || seconds > hi + 0.5 / fps;
        })
      )
        continue;
      const cost =
        lengths.reduce((a, v, i) => a + (v - marks[i].length) ** 2, 0) +
        2 * (gap - ideal) ** 2 +
        (input.atM === undefined ? 0.3 * (at - start - 0.5 * travel) ** 2 : 0) +
        0.04 * Math.max(0, 0.59 - spans[j] / fps);
      if (!best || cost < best.cost) best = { cost, index: j, at, timing, lengths };
    }
  }
  if (!best)
    throw new StepCountError(
      'Allow more approach and recovery, move the obstacle or give both swings more time.',
    );
  const { index, at, timing, lengths } = best;
  for (const [i, q] of marks.entries()) {
    const span = timing[i] - (timing[i - 1] ?? 0);
    const speed = ((q.length ? lengths[i] / q.length : 1) * q.span) / span;
    q.effort = clamp(q.effort * speed, 0.7, 1.35);
    q.length = lengths[i];
    q.span = span;
    q.land = timing[i];
  }
  return {
    index,
    atM: at,
    marginM,
    leading: index % 2 ? (lead === 'l' ? 'r' : 'l') : lead,
    box: {
      name: 'Low beam',
      marginM,
      min: [-0.44, floor, at - depth / 2],
      max: [0.44, floor + height, at + depth / 2],
    },
  };
}

// The leading shoe needs time to descend beyond the far edge. The
// trailing shoe rises earlier, while it is still near the takeoff mark.
export function raiseSwing(
  sampler: PoseSampler,
  shoes: Shoes,
  route: Route,
  sub: number,
  side: Side,
  goals: SoleGoal[],
) {
  const cross = route.crossing;
  if (!cross) return;
  const leading = side === cross.leading;
  const { lift, land } = route.steps[cross.index + (leading ? 0 : 1)];
  const { box, marginM } = cross,
    height = box.max[1] - box.min[1];
  const a = lift * sub,
    b = land * sub,
    hz = route.fps * sub;
  const padding = Math.max(2, Math.ceil(hz * 0.08));
  const offset = Math.max(0, a - padding);
  const span = goals.slice(offset, b + padding + 1);
  const frozen = span.map((_, i) => i + offset <= a || i + offset >= b);
  const peak = leading ? 0.535 : 0.36;
  const required = span.map((goal, i) => {
    if (frozen[i]) return Infinity;
    const bottom = lowSole(swingSole(sampler.rig, shoes, side, goal), box);
    return bottom ? bottom.y - box.max[1] - marginM - 0.019 : 0;
  });
  const request = span.map((_, i) => {
    if (frozen[i]) return 0;
    const u = (i + offset - a) / (b - a);
    const t = u < peak ? u / peak : (1 - u) / (1 - peak);
    const amplitude = height + marginM + (leading ? 0.034 : 0.058);
    return -amplitude * Math.sin(0.5 * Math.PI * t) ** 2;
  });
  const liftBy = fitPath(request, required, hz, 0.046, frozen, 0.029);
  span.forEach((goal, i) => {
    if (!frozen[i]) goal.swingAnkle!.y += Math.max(0, -liftBy[i]);
  });
}

// Temporarily free the arms from the body, and let the gaze lead
// the raised foot. Return to the original passage after the second foot.
export function crossingPosture(route: Route, rows: Staging[]) {
  if (!route.crossing) return;
  const { index, box } = route.crossing;
  const a = route.steps[index],
    b = route.steps[index + 1];
  const fps = route.fps,
    load = clamp((box.max[1] - box.min[1]) / 0.14, 0.4, 1.15);
  for (const [f, q] of rows.entries()) {
    const look =
      gate((f - a.lift + 0.98 * fps) / (0.64 * fps)) *
      gate((a.land - f + 0.04 * fps) / (0.48 * fps));
    const steady =
      gate((f - a.lift + 0.4 * fps) / (0.59 * fps)) *
      gate((b.land + 0.35 * fps - f) / (0.51 * fps));
    if (!look && !steady) continue;
    q.gaze![0] += load * (look * 14 + 2 * steady);
    for (const s of ['l', 'r'] as const) {
      q.spread![s] += load * steady * 4.5;
      q.bend[s] += load * steady * 4.1;
    }
  }
}

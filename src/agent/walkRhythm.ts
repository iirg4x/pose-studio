import { rollTiming } from './footRoll';
import { restBounds } from './walkRest';
import { MathUtils } from 'three';
import { range, shape, type Side } from './physicalModel';
import { smooth } from './worldTracks';

/** Only these failures can be addressed by trying another number of steps. */
export class StepCountError extends Error {}

export interface WalkingRhythm {
  /** A contact to contact speed weight per landing, in chronological order. */
  pace?: number[];
  variation?: number;
  seed?: number;
  favor?: Side;
  /** Scale arm excursion without retiming the lower body. */
  armSwing?: number;
  /** Nominal peak-to-peak forward wrist travel relative to the pelvis. */
  wristTravelM?: number;
  /** Blend in an empirical timing profile during two-foot support. */
  transfer?: number;
  /** Blend in coordinated heel, stance-leg and trunk timing on level ground. */
  stanceFit?: number;
  /** Heel strike, transfer onto the ball and recovery of the swinging foot. */
  footRoll?: number;
  /** Coordinate the lumbar curve, ribs, shoulder line and head direction. */
  trunkFollow?: number;
  /** Coordinate the lane, the knee path and the recovery of each shoe. */
  footPlacement?: number;
  /** Anticipatory transfer and the first two swings of a finite walk. */
  startFromRest?: number;
}

export const overgroundRanges = {
  stanceWidthM: [0.135, 0.34],
  clearanceM: [0.005, 0.12],
  stepLengthM: [0.32, 0.82],
  stepSeconds: [0.385, 0.9],
  minimumFps: 20,
  rest: restBounds,
  stepOver: {
    heightM: [0.025, 0.18],
    depthM: [0.025, 0.16],
    marginM: [0.015, 0.075],
    widthM: 0.88,
    cycle: false,
  },
  carry: { side: ['l', 'r'], massKg: [0.25, 16] },
  turn: { yawDeg: [-150, 150], maxRadPerStep: 0.56, positive: 'left', cycle: false },
  rhythm: {
    transfer: [0, 1],
    stanceFit: [0, 1],
    footRoll: [0, 1],
    trunkFollow: [0, 1],
    footPlacement: [0, 1],
    startFromRest: [0, 1],
    pace: [0.76, 1.24],
    variation: [0, 1],
    armSwing: [0.45, 1.4],
    wristTravelM: [0.21, 0.56],
    seed: [0, 2147483647],
  },
} as const;
const { clamp, lerp, euclideanModulo: mod } = MathUtils;
type PlanInput = {
  cycle: boolean;
  steps: number;
  lead: Side;
  fps: number;
  hz: number;
  frames: number;
  duration: number;
  distance: number;
  nominal: number;
  width: number;
  fitWidth: boolean;
  clearance: number;
};

function seedStream(seed: number) {
  // Integer arithmetic makes regeneration independent of ambient state.
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x80000000 - 1;
  };
}

/** Set the marks and the clock first. Variation is correlated across
 * contacts, never sampled on the frame clock. Normalize each channel to
 * keep both a finite destination and a repeated route exact. */
export function makeRhythm(options: WalkingRhythm, plan: PlanInput) {
  shape(options, [
    'pace',
    'variation',
    'seed',
    'favor',
    'armSwing',
    'transfer',
    'wristTravelM',
    'stanceFit',
    'footRoll',
    'trunkFollow',
    'footPlacement',
    'startFromRest',
  ]);
  const {
    steps: n,
    cycle,
    duration,
    fps,
    frames,
    distance,
    nominal,
    width,
    clearance,
    lead,
  } = plan;
  const {
    footRoll = 0,
    trunkFollow = 0,
    footPlacement = 0,
    startFromRest = 0,
    stanceFit = footRoll ? 1 : 0,
    transfer = footRoll ? 1 : 0,
    pace,
    variation = 0.7,
    seed = 41,
    armSwing = 1,
    favor,
  } = options;
  const bounds = overgroundRanges.rhythm;
  const { wristTravelM } = options;
  if (wristTravelM !== undefined) {
    range(wristTravelM, 'wristTravelM', ...bounds.wristTravelM);
    if (options.armSwing !== undefined)
      throw Error('Choose wristTravelM or armSwing for the arm motion.');
  }
  range(startFromRest, 'startFromRest', ...bounds.startFromRest);
  range(footPlacement, 'footPlacement', ...bounds.footPlacement);
  range(trunkFollow, 'trunkFollow', ...bounds.trunkFollow);
  range(footRoll, 'footRoll', ...bounds.footRoll);
  range(stanceFit, 'stanceFit', ...bounds.stanceFit);
  range(transfer, 'transfer', ...bounds.transfer);
  // These changes were fitted to ordinary overground walking. Use
  // a smooth blend at slower and faster speeds, where the movement
  // and the time available on a narrow contact patch are different.
  const speed = (nominal * fps) / duration;
  const response =
    stanceFit *
    smooth(clamp((speed - 0.78) / 0.3, 0, 1)) *
    smooth(clamp((1.77 - speed) / 0.32, 0, 1));
  range(variation, 'variation', ...bounds.variation);
  range(armSwing, 'armSwing', ...bounds.armSwing);
  range(seed, 'seed', ...bounds.seed);
  if (!Number.isInteger(seed)) throw Error('Use an integer seed.');
  if (favor !== undefined && favor !== 'l' && favor !== 'r')
    throw Error('Choose l or r for favor.');
  if (pace !== undefined) {
    if (!Array.isArray(pace) || pace.length !== n)
      throw Error('Use one relative pace per step, including the last landing.');
    for (const v of pace) range(v, 'pace', ...bounds.pace);
  }
  const random = seedStream(seed);
  const neighbor = (i: number) => (cycle ? mod(i, n) : clamp(i, 0, n - 1));
  const wave = () => {
    const v = Array.from({ length: n }, random);
    return v.map(
      (x, i) => (0.22 * v[neighbor(i - 1)] + 0.56 * x + 0.22 * v[neighbor(i + 1)]) * variation,
    );
  };
  const drift = wave(),
    timing = wave(),
    stride = wave(),
    stance = wave(),
    height = wave(),
    swing = wave();
  const parts = Array.from({ length: n }, (_, i) => {
    const left = i % 2 ? lead === 'r' : lead === 'l';
    const side = left ? 'l' : 'r';
    const bias = favor ? (favor === side ? 1 : -1) : 0;
    const paceWeight = (pace?.[i] ?? 1) * (1 + 0.094 * drift[i] + 0.018 * bias * variation);
    const t = paceWeight ** -0.58 * (1 + 0.046 * timing[i]);
    const advance = paceWeight ** 0.42 * (1 + 0.057 * stride[i]);
    // The first and braking steps are partial advances. The final foot
    // closes without adding any travel. A cyclic take has no such edges.
    const factor = cycle ? 1 : i === 0 ? 0.85 : i === n - 2 ? 0.75 : i === n - 1 ? 0 : 1;
    const interval = cycle ? 1 : i === 0 ? 1.595 : i === 1 ? 1.075 : 1;
    const authored = clamp(width + 0.024 * stance[i], ...overgroundRanges.stanceWidthM);
    // A foot mark is the centre of the sole. Manny's heels sit about
    // 19 mm inside these marks. Keep the base of support at rest and
    // blend the lane on the first partial step.
    const blend = plan.fitWidth
      ? footPlacement * (cycle ? 1 : i >= n - 2 ? 0 : i === 0 ? 0.5 : 1)
      : 0;
    const walkingWidth = clamp(0.122 + 0.024 * stance[i], 0.114, 0.148);
    return {
      t: t * interval,
      d: advance * factor,
      factor,
      interval,
      width: blend ? lerp(authored, walkingWidth, blend) : authored,
      clearance: clamp(clearance * (1 + 0.34 * height[i]), ...overgroundRanges.clearanceM),
      arm: armSwing * (1 + 0.15 * swing[i]),
    };
  });
  const tTotal = parts.reduce((a, b) => a + b.t, 0);
  const dTotal = parts.reduce((a, b) => a + b.d, 0);
  const available = cycle ? frames : frames - Math.round(1.05 * duration);
  let previous = 0,
    elapsed = 0;
  const marks = parts.map(({ t, d, interval, factor, ...q }, i) => {
    elapsed += t;
    const land = Math.round((available * elapsed) / tTotal);
    const span = land - previous;
    previous = land;
    const length = (distance * d) / dTotal;
    const secs = span / fps / interval;
    const [tMin, tMax] = overgroundRanges.stepSeconds;
    if (span < 5 || secs < tMin - 0.5 / fps || secs > tMax + 0.5 / fps)
      throw new StepCountError(
        'Step ' +
          i +
          ' needs a different pace or end frame. The normalized duration is ' +
          secs.toFixed(3) +
          ' seconds.',
      );
    if (
      factor &&
      (length / factor < overgroundRanges.stepLengthM[0] - 1e-7 ||
        length / factor > overgroundRanges.stepLengthM[1] + 1e-7)
    )
      throw new StepCountError(
        'Step ' +
          i +
          ' exceeds the overground step length range after normalization. Adjust distance or pace.',
      );
    return {
      ...q,
      land,
      span,
      length,
      effort: clamp(
        ((factor ? length / (factor * nominal) : 1) * duration * interval) / span,
        0.7,
        1.35,
      ),
    };
  });
  const count = cycle ? n + 8 : n;
  const padded = Array.from({ length: count }, (_, i) => {
    if (!cycle) return marks[i];
    // Four extra contacts on each end warm up the leg and torso responses.
    // Each interior footfall k+n repeats exactly k+frames, even for an odd
    // number of display frames in the entire phrase.
    const j = i - 4,
      base = marks[mod(j, n)];
    const anchor =
      1.67 * duration + [-3, -2, -1].reduce((sum, k) => sum + marks[mod(k, n)].span, 0);
    const land = Math.round(anchor) + base.land + Math.floor(j / n) * frames;
    return {
      ...base,
      land,
      length: base.length * (i === 0 ? 0.85 : i === count - 1 ? 0 : i === count - 2 ? 0.75 : 1),
    };
  });
  const originZ = cycle
    ? 0.072 + marks.at(-1)!.length / 2 - padded.slice(0, 4).reduce((s, r) => s + r.length, 0)
    : 0.072;
  const end = cycle ? padded.at(-1)!.land + Math.round(1.05 * duration) : frames;
  if (padded[0].land < 6)
    throw new StepCountError('The warm-up is too short. Reduce pace contrast.');
  return {
    padded,
    originZ,
    end,
    seed,
    variation,
    favor,
    armSwing,
    transfer,
    wristTravelM,
    stanceFit,
    response,
    footRoll,
    trunkFollow,
    footPlacement,
    startFromRest,
    roll: rollTiming(nominal, response, footRoll, plan.hz, trunkFollow, footPlacement),
  };
}

export type Rhythm = ReturnType<typeof makeRhythm>;

/** Continuous contact phase with shared derivatives on both sides of
 * each landing. The arms, pelvis and spine use the same changing clock. */
export function stepClock(rhythm: Rhythm, frame: number) {
  const events = rhythm.padded;
  let i = 0;
  while (i < events.length - 2 && events[i + 1].land <= frame) i++;
  const a = events[i],
    b = events[i + 1];
  const { phase, blend, u } = contactPhase(events, i, frame);
  const step = i + phase;
  return {
    step,
    edge: smooth(clamp(step + 0.26, 0, 1)) * smooth(clamp(events.length - 1.6 - step, 0, 1)),
    effort: lerp(a.effort, b.effort, blend),
    arm: lerp(a.arm, b.arm, blend),
    drive: (b.effort - a.effort) * 4 * u * (1 - u),
  };
}

// Cubic Hermite with a shared phase velocity at landings. Equal
// intervals retain a linear clock, including its exact sample positions.
export function contactPhase(events: { land: number }[], i: number, frame: number) {
  const a = events[i],
    b = events[i + 1];
  const dt = b.land - a.land;
  const t = (frame - a.land) / dt;
  const prev = i ? events[i - 1].land : a.land - dt;
  const next = events[i + 2]?.land ?? b.land + dt;
  const va = (2 * dt) / (b.land - prev),
    vb = (2 * dt) / (next - a.land);
  const u = clamp(t, 0, 1),
    blend = smooth(u);
  const phase =
    va === 1 && vb === 1
      ? t
      : t < 0
        ? t * va
        : t > 1
          ? 1 + (t - 1) * vb
          : u * u * (3 - 2 * u) + u * (1 - u) * ((1 - u) * va - u * vb);
  return { phase, u, blend, span: va === 1 && vb === 1 ? dt : lerp(dt / va, dt / vb, blend) };
}

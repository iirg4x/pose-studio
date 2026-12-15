import { footwork, passingClearance, type FootPhase, type Clearance } from './footwork';
import { stanceTiming } from './stanceTiming';
import { Vector3, MathUtils } from 'three';
import { round } from './contactGeometry';
import type { Side } from './physicalModel';

// Descriptive 10th, median and 90th percentiles in the development sample.
// See the source and processing notes in docs/MECHANICS.md. These are
// comparisons with unloaded level walking, never anatomical limits.
const reference = {
  verticalTravel: {
    joint: 'pelvis',
    unit: 'mm',
    range: [39.2, 49, 57],
    action: 'Check the rise over the support leg and weight acceptance after the next heel strike.',
  },
  lateralTravel: {
    joint: 'pelvis',
    unit: 'mm',
    range: [21.7, 30.4, 46.7],
    action: 'Compare the width of the marks and the pressure shift between the legs.',
  },
  heelLowering: {
    joint: 'foot',
    unit: '% stride',
    range: [8, 9, 11],
    action: 'Check how fast the forefoot settles after the heel first touches.',
  },
  loadingBend: {
    joint: 'knee',
    unit: 'deg',
    range: [11.6, 15.3, 21.9],
    action: 'Inspect the change in knee flexion while weight moves onto the leg.',
  },
  strikeBend: {
    joint: 'knee',
    unit: 'deg',
    range: [2.8, 6, 10.7],
    action: 'Check for crouching or a locked knee at heel strike.',
  },
  supportBend: {
    joint: 'knee',
    unit: 'deg',
    range: [3.2, 9.5, 14.2],
    action: 'Check leg extension while the body passes over the planted foot.',
  },
  headNod: {
    joint: 'head',
    unit: 'deg',
    range: [2.6, 4.4, 7.9],
    action: 'Check for a frozen head or excessive nodding. Preserve a deliberate gaze.',
  },
  kneePeak: {
    joint: 'knee',
    unit: '% stride',
    range: [72, 74, 76],
    action: 'Compare the timing of knee recovery with toe release and the next heel strike.',
  },
  hipTurn: {
    joint: 'pelvis',
    unit: 'deg',
    range: [8, 13.4, 20.9],
    action: 'Check pelvic rotation in the direction of the reaching leg.',
  },
  shoulderTurn: {
    joint: 'chest',
    unit: 'deg',
    range: [4.6, 7.7, 11.6],
    action: 'Check the arc of the shoulder line from above.',
  },
  counterTurn: {
    joint: 'spine',
    unit: 'deg',
    range: [13.5, 18.4, 26.8],
    action: 'Inspect opposing shoulder and pelvic rotation through weight transfer.',
  },
  handTrail: {
    joint: 'hand',
    unit: '% stride',
    range: [0, 5, 9.3],
    action: 'Check the reversal at the back of the arm swing near heel contact.',
  },
  handPeak: {
    joint: 'hand',
    unit: '% stride',
    range: [46, 49, 52],
    action: 'Check when the wrist reaches the front of its arc relative to the opposite heel.',
  },
} as const;
type Metric = keyof typeof reference;
type Foot = {
  knee: number;
  wrist: Vector3;
  pitch: number;
  shank: Vector3;
  ankle: number;
  footVector: Vector3;
  clearance: number;
  patch: Clearance['patch'];
};
type Row = {
  frame: number;
  pelvis: Vector3;
  shoulders: Vector3;
  shoulderCenter: Vector3;
  nod: number;
  forward: Vector3;
  rootYaw: number;
  l: Foot;
  r: Foot;
};
type Step = {
  obstacles?: string[];
  side: Side;
  through: boolean;
  lift: number;
  land: number;
  stepLengthM: number | null;
};
type Notice = {
  metric: Metric;
  joint: string;
  side: Side;
  frame: number;
  from: number;
  to: number;
  unit: string;
  measured: number;
  low: number;
  high: number;
  direction: 'low' | 'high';
  action: string;
};

type MotionFrame = FootPhase & {
  height: number;
  lateral: number;
  hand: number;
  outward: number;
  shoulder: number;
  frame: number;
  knee: number;
  twist: number;
  nod: number;
};
type Trace = {
  side: Side;
  from: number;
  to: number;
  series: MotionFrame[];
  clearance: Clearance | null;
};
function variability(values: number[]) {
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
  return {
    count: values.length,
    min: round(Math.min(...values)),
    mean: round(mean),
    max: round(Math.max(...values)),
    sd: round(sd),
  };
}

// Compare the movement of each limb with its own next complete stride,
// after removing the net advance and aligning heel strike and toe-off.
// A deliberate one-stride loop has no independent repeats to compare.
function rhythm(
  traces: Trace[],
  steps: Step[],
  end: number,
  fps: number,
  periodic: boolean,
  payloadHands: readonly Side[],
  loaded: boolean,
) {
  const pairs = traces.flatMap((a, i) => {
    const next = traces[i + 1];
    if (!next || next.side === a.side) return [];
    const b = traces[i + 2];
    if (!b || a.to !== b.from || a.side !== b.side) return [];
    function rms(key: keyof MotionFrame, scale = 1) {
      const sum = a.series.reduce((s, q, j) => s + (q[key] - b.series[j][key]) ** 2, 0);
      return round(scale * Math.sqrt(sum / a.series.length));
    }
    return [
      {
        side: a.side,
        from: a.from,
        again: b.from,
        verticalMm: rms('height'),
        lateralMm: rms('lateral'),
        wristMm: rms('hand', 1000),
        kneeDeg: rms('knee'),
        twistDeg: rms('twist'),
        nodDeg: rms('nod'),
      },
    ];
  });
  const through = steps.flatMap(({ land, through, stepLengthM }, i) => {
    const prev = steps[i - 1] ?? (periodic ? steps.at(-1) : undefined);
    if (!through || !prev || stepLengthM === null) return [];
    const dt = land - prev.land + (i === 0 ? end : 0);
    return [{ ms: (1000 * dt) / fps, m: stepLengthM }];
  });
  return {
    intervalMs: variability(through.map((q) => q.ms)),
    lengthM: variability(through.map((q) => q.m)),
    pairs,
    stance: stanceTiming(traces, loaded),
    footwork: footwork(traces, loaded),
    wrists: traces.map(({ side, from, to, series }) => {
      const extrema = (key: 'hand' | 'outward', sign: number) =>
        series.reduce((a, b) => (sign * (a[key] - b[key]) >= 0 ? a : b));
      const front = extrema('hand', 1),
        back = extrema('hand', -1);
      const near = extrema('outward', -1),
        far = extrema('outward', 1);
      return {
        side,
        from,
        to,
        loaded: payloadHands.includes(side),
        travelMm: round((front.hand - back.hand) * 1000),
        lateralMm: round((far.outward - near.outward) * 1000),
        forward: { frame: front.frame, mm: round(1000 * front.hand) },
        trailing: { frame: back.frame, mm: round(1000 * back.hand) },
        nearest: { frame: near.frame, mm: round(1000 * near.outward) },
      };
    }),
  };
}

export function reviewStrides(
  rows: Row[],
  steps: Step[],
  travel: Vector3,
  dt: number,
  fps: number,
  periodic: boolean,
  loaded = false,
  payloadHands: readonly Side[] = [],
) {
  const n = rows.length - 1,
    end = n / dt;
  const cues: Notice[] = [];
  const strides = [];
  const traces: Trace[] = [];
  const crossing: { side: Side; from: number; to: number; obstacles: string[] }[] = [];
  const turning: { side: Side; from: number; to: number; turnDeg: number }[] = [];
  let sum = 0,
    count = 0;
  // Compare complete, alternating strides. At a repeated endpoint each
  // mark has neighbors on both sides, including the split stance.
  for (const [i, step] of steps.entries()) {
    const next = steps[i + 1] ?? (periodic ? steps[0] : undefined);
    const again = steps[i + 2] ?? (periodic ? steps[(i + 2) % steps.length] : undefined);
    if (
      !step.through ||
      !next?.through ||
      !again?.through ||
      again.side !== step.side ||
      next.side === step.side
    )
      continue;
    const { side, land: a } = step;
    const b = next.land + (next.land <= a ? end : 0);
    const c = again.land + (again.land <= a ? end : 0);
    const lift = again.lift + (again.lift <= a ? end : 0);
    if (!(a < b && b < lift && lift < c) || c - a < 0.7 * fps || c - a > 1.55 * fps) continue;
    // A high, deliberately delayed recovery is appropriate here. Keep
    // these steps out of level-walking targets and corrective suggestions.
    const obstacles = [...new Set([step, next, again].flatMap((q) => q.obstacles ?? []))];
    if (obstacles.length) {
      crossing.push({ side, from: a, to: again.land, obstacles });
      continue;
    }
    const u = rows[a * dt],
      v = rows[c * dt === n ? n : (c * dt) % n];
    // A broad corner is intentional horizontal movement. Do not
    // interpret the turning arc as a lateral shuffle or excess hip twist.
    const yaw = MathUtils.euclideanModulo(v.rootYaw - u.rootYaw + 180, 360) - 180;
    if (Math.abs(yaw) > 5) {
      turning.push({ side, from: a, to: again.land, turnDeg: round(yaw) });
      continue;
    }
    const finish =
      c * dt === n
        ? rows[n].pelvis.clone()
        : v.pelvis.clone().addScaledVector(travel, c > end ? 1 : 0);
    const axis = finish.clone().sub(u.pelvis).setY(0).normalize();
    if (axis.dot(u.forward) < 0.9) continue;
    const lateral = axis.clone().cross(new Vector3(0, 1, 0));
    const towardFoot = lateral.clone().multiplyScalar(side === 'l' ? -1 : 1);
    const shoulderOffset = (r: Row) => r.shoulderCenter.clone().sub(r.pelvis).dot(towardFoot);
    const firstShoulder = shoulderOffset(u),
      lastShoulder = shoulderOffset(v);
    const series = Array.from({ length: 101 }, (_, pct) => {
      // Align the two strikes and first toe-off before comparing the
      // timing of extrema. Spatial residuals remove net floor travel.
      const f =
        pct <= 50
          ? MathUtils.lerp(a, b, pct / 50)
          : pct <= 61
            ? MathUtils.lerp(b, lift, (pct - 50) / 11)
            : MathUtils.lerp(lift, c, (pct - 61) / 39);
      const k = f * dt;
      function at(ix: number) {
        const j = ix > n ? ix - n : ix;
        const r = rows[j],
          leg = r[side];
        const residual = r.pelvis
          .clone()
          .addScaledVector(travel, ix > n ? 1 : 0)
          .sub(u.pelvis.clone().lerp(finish, (ix / dt - a) / (c - a)));
        const turn = (dir: Vector3) =>
          MathUtils.radToDeg(Math.atan2(dir.dot(lateral), dir.dot(axis)));
        const hips = turn(r.forward),
          shoulders = turn(r.shoulders);
        return {
          hips,
          shoulders,
          twist: hips - shoulders,
          knee: leg.knee,
          ankle: 1000 * leg.ankle,
          shank: MathUtils.radToDeg(Math.atan2(leg.shank.dot(axis), -leg.shank.y)),
          footAngle: MathUtils.radToDeg(
            Math.atan2(-leg.footVector.y, Math.hypot(leg.footVector.x, leg.footVector.z)),
          ),
          pitch: leg.pitch,
          nod: r.nod,
          height: residual.y * 1000,
          lateral: residual.dot(lateral) * 1000,
          shoulder:
            1000 *
            (shoulderOffset(r) -
              MathUtils.lerp(firstShoulder, lastShoulder, (ix / dt - a) / (c - a))),
          hand: leg.wrist.clone().sub(r.pelvis).dot(axis),
          outward: leg.wrist.clone().sub(r.pelvis).dot(lateral) * (side === 'l' ? -1 : 1),
        };
      }
      const lo = at(Math.floor(k)),
        hi = at(Math.ceil(k));
      for (const key of Object.keys(lo) as (keyof typeof lo)[])
        lo[key] = MathUtils.lerp(lo[key], hi[key], k % 1);
      return { ...lo, pct, frame: round(f > end ? f - end : f) };
    });
    type Field =
      | 'hips'
      | 'shoulders'
      | 'twist'
      | 'knee'
      | 'pitch'
      | 'nod'
      | 'height'
      | 'lateral'
      | 'hand';
    const extreme = (key: Field, from = 0, to = 100, sign = 1) =>
      series.slice(from, to + 1).reduce((a, b) => (sign * (a[key] - b[key]) >= 0 ? a : b));
    const values: Partial<Record<Metric, number>> = {};
    const record = (metric: Metric, measured: number, frame: number) => {
      const {
        joint,
        range: [low, median, high],
        unit,
        action,
      } = reference[metric];
      // The stored reference is rounded to a tenth. Sub-resolution
      // differences in a decoded rig should not toggle a cue.
      measured = Math.round(measured * 10) / 10;
      values[metric] = measured;
      if (loaded) return;
      const direction = measured < low ? 'low' : measured > high ? 'high' : null;
      if (direction) {
        const distance =
          direction === 'low'
            ? (low - measured) / Math.max(0.01, median - low)
            : (measured - high) / (high - median);
        sum += Math.min(distance, 5);
        cues.push({
          metric,
          joint,
          side,
          from: a,
          to: again.land,
          frame,
          unit,
          measured: round(measured),
          low,
          high,
          direction,
          action,
        });
      }
      count++;
    };
    const up = extreme('height'),
      sway = extreme('lateral'),
      nod = extreme('nod');
    record('verticalTravel', up.height - extreme('height', 0, 100, -1).height, up.frame);
    record('lateralTravel', sway.lateral - extreme('lateral', 0, 100, -1).lateral, sway.frame);
    record('headNod', nod.nod - extreme('nod', 0, 100, -1).nod, nod.frame);
    for (const [metric, field] of [
      ['hipTurn', 'hips'],
      ['shoulderTurn', 'shoulders'],
      ['counterTurn', 'twist'],
    ] as const) {
      const high = extreme(field);
      record(metric, high[field] - extreme(field, 0, 100, -1)[field], high.frame);
    }
    const flat = series.find((r) => r.pitch > -3);
    record('heelLowering', flat?.pct ?? 100, flat?.frame ?? again.land);
    const load = extreme('knee', 5, 19);
    const support = extreme('knee', 25, 44, -1);
    record(
      'strikeBend',
      (series[0].knee + series[100].knee) / 2,
      series[0].knee > series[100].knee ? a : again.land,
    );
    record('supportBend', support.knee, support.frame);
    record('loadingBend', load.knee - extreme('knee', 0, 5, -1).knee, load.frame);
    const peak = extreme('knee', 61, 100),
      hand = extreme('hand');
    record('kneePeak', peak.pct, peak.frame);
    const trail = extreme('hand', 0, 100, -1);
    record('handTrail', trail.pct > 75 ? trail.pct - 100 : trail.pct, trail.frame);
    record('handPeak', hand.pct, hand.frame);
    traces.push({
      side,
      from: a,
      to: again.land,
      series,
      clearance: passingClearance(rows, side, lift, c, dt),
    });
    strides.push({ side, from: a, to: again.land, seconds: round((c - a) / fps), values });
  }
  return {
    source: '10.17632/svx74xcrjr.2',
    ...(loaded ? { referenceExcluded: 'loaded' as const } : {}),
    strides,
    cues,
    rhythm: rhythm(traces, steps, end, fps, periodic, payloadHands, loaded),
    ...(turning.length ? { turning } : {}),
    ...(crossing.length ? { crossing } : {}),
    meanDeparture: count ? round(sum / count) : null,
  };
}

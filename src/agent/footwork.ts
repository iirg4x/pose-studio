import type { Vector3 } from 'three';
import { round } from './contactGeometry';
import type { Side } from './physicalModel';

// P10, median and P90. Walking trials and conventions are documented in
// MECHANICS.md (Horst et al. 2019, CC BY 4.0). These are observations on
// another population and marker set. Never use them to certify a pose.
const ranges = {
  shankAtStrike: [18.7, 21.7, 25.2],
  shankAtLoading: [11, 14.1, 17.7],
  earlyYield: [0.4, 2.3, 4],
  peakYield: [2.8, 3.5, 4.9],
  reversal: [0, 0, 0.1],
  verticalSettle: [-9.6, -4.5, 1.1],
  risingHeel: [19.6, 30, 42.8],
  release: [71.3, 82.3, 99],
  swingApex: [127.7, 141.6, 160.2],
} as const;
type Metric = keyof typeof ranges;
export interface FootPhase {
  knee: number;
  height: number;
  frame: number;
  ankle: number;
  shank: number;
  footAngle: number;
}
interface Sole {
  clearance: number;
  patch: 'heel' | 'sole' | 'toe';
}
export interface Clearance {
  frame: number;
  mm: number;
  patch: Sole['patch'];
}

// Use actual sampled sole points, not the ankle pivot or the averaged
// toe marker. Ignore take-off and landing, where zero clearance is normal.
export function passingClearance(
  rows: ({ frame: number } & Record<Side, Sole>)[],
  side: Side,
  lift: number,
  land: number,
  sub: number,
): Clearance | null {
  const period = rows.length - 1,
    window = (land - lift) * 0.2;
  const begin = Math.ceil((lift + window) * sub),
    end = Math.floor((land - window) * sub);
  let best: Clearance | null = null;
  for (let i = begin; i <= end; i++) {
    const row = rows[i < 0 ? i + period : i > period ? i - period : i],
      foot = row[side];
    const mm = round(1000 * foot.clearance);
    if (!best || mm < best.mm) best = { frame: round(row.frame), mm, patch: foot.patch };
  }
  return best;
}

// Measure short catches on the original time grid. Phase-aligned strides
// can average a large acceleration across two intervals. Never compare
// an unfiltered derivative directly to a filtered motion-capture trace.
export function landingMotion(
  rows: ({ frame: number } & Record<Side, { kneePoint: Vector3; anklePoint: Vector3 }>)[],
  side: Side,
  land: number,
  fps: number,
  sub: number,
  travel?: Vector3,
) {
  const sampleHz = fps * sub,
    period = rows.length - 1,
    center = land * sub;
  const radius = Math.floor(0.09 * sampleHz);
  const first = travel ? center - radius : Math.max(1, center - radius);
  const last = travel ? center + radius : Math.min(period - 1, center + radius);
  if (first > last || period < 2) return null;
  const peak = (joint: 'kneePoint' | 'anklePoint') => {
    const at = (i: number) => {
      if (i >= 0 && i <= period) return rows[i][side][joint].clone();
      const shift = Math.floor(i / period);
      return rows[i - period * shift][side][joint].clone().addScaledVector(travel!, shift);
    };
    let maximum = -1,
      frame = 0;
    for (let i = first; i <= last; i++) {
      const magnitude =
        at(i - 1)
          .add(at(i + 1))
          .addScaledVector(at(i), -2)
          .length() *
        sampleHz ** 2;
      if (magnitude > maximum) {
        maximum = magnitude;
        frame = rows[i >= 0 && i <= period ? i : i - period * Math.floor(i / period)].frame;
      }
    }
    return { frame: round(frame), mps2: round(maximum) };
  };
  return {
    sampleHz,
    samples: last - first + 1,
    knee: peak('kneePoint'),
    ankle: peak('anklePoint'),
  };
}

export function footwork(
  strides: {
    side: Side;
    from: number;
    to: number;
    series: FootPhase[];
    clearance: Clearance | null;
  }[],
  loaded: boolean,
) {
  const observations = strides.map(({ side, from, to, series: s, clearance }) => {
    // Subtract this foot's own flat-stance values. Shoe thickness and
    // the bind angle of the metatarsals vary from rig to rig.
    const mean = (k: 'ankle' | 'footAngle') => s.slice(16, 26).reduce((v, r) => v + r[k], 0) / 10;
    const rest = mean('ankle'),
      offset = mean('footAngle');
    const point = (pct: number) => ({
      pct,
      frame: s[pct].frame,
      shankDeg: round(s[pct].shank),
      footDeg: round(s[pct].footAngle - offset),
      ankleRiseMm: round(s[pct].ankle - rest),
      kneeDeg: round(s[pct].knee),
      pelvisMm: round(s[pct].height),
    });
    let apex = 61;
    for (let i = 62; i < 90; i++) if (s[i].ankle > s[apex].ankle) apex = i;
    const strike = point(0),
      accepting = point(5),
      push = point(50),
      release = point(61),
      swing = point(apex);
    const yieldDeg = round(s[2].knee - s[0].knee);
    // A good strike pose can still hide a sharp catch and release. Use
    // equal intervals on the stride clock, independent of editor fps.
    let start = 0,
      reversal = 0,
      largest = 0,
      at = 0;
    const change = (i: number) => s[i + 2].knee - s[i].knee;
    for (let i = 1; i <= 10; i++) {
      if (change(i) > change(start)) start = i;
      if (i >= 10) continue;
      const drop = Math.max(0, s[i - 1].knee - s[i].knee);
      reversal += drop;
      if (drop > largest) {
        largest = drop;
        at = i;
      }
    }
    const cues: {
      metric: Metric;
      joint: string;
      frame: number;
      unit: 'deg' | 'mm';
      measured: number;
      direction: 'low' | 'high';
    }[] = [];
    function check(
      metric: Metric,
      joint: string,
      frame: number,
      value: number,
      unit: 'deg' | 'mm',
    ) {
      if (loaded) return;
      const measured = Math.round(10 * value) / 10,
        [low, , high] = ranges[metric];
      if (measured < low || measured > high)
        cues.push({
          metric,
          joint,
          frame,
          unit,
          measured,
          direction: measured < low ? 'low' : 'high',
        });
    }
    check('shankAtStrike', 'calf', strike.frame, strike.shankDeg, 'deg');
    check('shankAtLoading', 'calf', accepting.frame, accepting.shankDeg, 'deg');
    check('earlyYield', 'knee', s[2].frame, yieldDeg, 'deg');
    check('peakYield', 'knee', s[start + 2].frame, change(start), 'deg');
    check('reversal', 'knee', s[at].frame, reversal, 'deg');
    check('verticalSettle', 'pelvis', accepting.frame, accepting.pelvisMm, 'mm');
    check('risingHeel', 'foot', push.frame, push.ankleRiseMm, 'mm');
    check('release', 'foot', release.frame, release.ankleRiseMm, 'mm');
    check('swingApex', 'foot', swing.frame, swing.ankleRiseMm, 'mm');
    return {
      side,
      from,
      to,
      strike,
      accepting,
      push,
      release,
      swing,
      clearance,
      earlyYield: { pct: 2, frame: s[2].frame, changeDeg: yieldDeg },
      peakYield: { from: s[start].frame, to: s[start + 2].frame, changeDeg: round(change(start)) },
      reversal: { frame: reversal ? s[at].frame : null, totalDeg: round(reversal) },
      cues,
    };
  });
  return { reference: loaded ? null : ranges, observations };
}

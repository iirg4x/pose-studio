import { round } from './contactGeometry';
import type { Side } from './physicalModel';

// The stance clock is aligned to heel contact, opposite contact and toe-off
// at 0, 50 and 61 percent. Ranges are descriptive, never validation rules.
// Adapted from Horst et al. 2019, CC BY 4.0. See docs/MECHANICS.md.
const ranges = {
  loadPeak: [12, 14, 16],
  extension: [35, 40, 43],
  crest: [28, 30, 33],
  earlyBend: [3.2, 6.1, 10],
  laterBend: [5.6, 9.1, 14],
  shoulderShift: [1.4, 6.4, 13.2],
} as const;
type TimingMetric = keyof typeof ranges;
type Phase = { knee: number; frame: number; height: number; shoulder: number };
type Stride = { side: Side; from: number; to: number; series: Phase[] };

export function stanceTiming(traces: Stride[], loaded: boolean) {
  const observations = traces.map(({ side, from, to, series: s }) => {
    // Search only the first half of the stride. The much larger bend
    // during recovery belongs to a different part of the motion.
    function peak(field: 'knee' | 'height', lo: number, hi: number, dir: number) {
      let best = lo;
      for (let j = lo + 1; j <= hi; j++) if (dir * (s[j][field] - s[best][field]) > 0) best = j;
      return best;
    }
    const bend = peak('knee', 0, 25, 1);
    const extension = peak('knee', 22, 46, -1);
    const crest = peak('height', 0, 45, 1);
    const point = (pct: number) => ({
      pct,
      frame: s[pct].frame,
      kneeDeg: round(s[pct].knee),
      pelvisMm: round(s[pct].height),
    });
    const early = s[5].knee - s[0].knee,
      later = s[15].knee - s[5].knee;
    const offset = s[10].shoulder;
    const cues: {
      metric: TimingMetric;
      joint: string;
      frame: number;
      measured: number;
      unit: '%' | 'deg' | 'mm';
      direction: 'early' | 'late' | 'low' | 'high';
    }[] = [];
    function check(
      metric: TimingMetric,
      joint: string,
      pct: number,
      value: number,
      unit: '%' | 'deg' | 'mm',
    ) {
      if (loaded) return;
      const [low, , high] = ranges[metric],
        measured = Math.round(10 * value) / 10;
      if (measured >= low && measured <= high) return;
      const direction =
        unit === '%' ? (measured < low ? 'early' : 'late') : measured < low ? 'low' : 'high';
      cues.push({ metric, joint, frame: s[pct].frame, measured, unit, direction });
    }
    check('loadPeak', 'knee', bend, bend, '%');
    check('extension', 'knee', extension, extension, '%');
    check('crest', 'pelvis', crest, crest, '%');
    check('earlyBend', 'knee', 5, early, 'deg');
    check('laterBend', 'knee', 15, later, 'deg');
    check('shoulderShift', 'chest', 10, offset, 'mm');
    return {
      side,
      from,
      to,
      atStrike: point(0),
      accepting: point(5),
      loaded: point(15),
      earlyBendDeg: round(early),
      laterBendDeg: round(later),
      loadPeak: point(bend),
      extension: point(extension),
      crest: point(crest),
      shoulderShift: { pct: 10, frame: s[10].frame, towardFootMm: round(offset) },
      cues,
    };
  });
  return { reference: loaded ? null : ranges, observations };
}

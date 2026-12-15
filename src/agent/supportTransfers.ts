import { round } from './contactGeometry';
import type { Side } from './physicalModel';

/** A geometric foot contact still counts when the foot is just unloaded.
 * A missing distribution, in contrast, cannot be interpreted as zero load. */
export interface SupportSample {
  support: Side | 'both' | 'none';
  load: { l: number; r: number; bodyWeights: number } | null;
}

type Transfer = {
  side: 'left' | 'right';
  from: number;
  to: number;
  wraps: boolean;
  durationMs: number;
  sampleCount: number;
  complete: boolean;
  missingFrames: number[];
  arrivingFraction: { early: number; middle: number; late: number } | null;
  halfFrame: number | null;
  peakBodyWeights: number | null;
};

/** Identify completed exchanges between opposite single-foot supports.
 * Ignore standing holds, hops, open spans and returns to the same foot.
 * A full loop has one repeated endpoint, so count that contact just once.
 * Fractions are one admissible force distribution, not force-plate readings. */
export function supportTransfers(
  rows: SupportSample[],
  fps: number,
  sub: number,
  periodic: boolean,
) {
  const n = rows.length - (periodic ? 1 : 0);
  const result: Transfer[] = [];
  const at = (j: number) => (periodic ? rows[(j + n) % n] : rows[j]);
  const frame = (i: number) => round((periodic ? i % n : i) / sub);
  for (let start = 0; start < n; start++) {
    if (rows[start].support !== 'both') continue;
    const before = at(start - 1)?.support;
    if (before !== 'l' && before !== 'r') continue;
    let last = start;
    while (last - start + 1 < n && at(last + 1)?.support === 'both') last++;
    const side = at(last + 1)?.support;
    if ((side !== 'l' && side !== 'r') || side === before) continue;
    const missingFrames: number[] = [],
      values: number[] = [];
    let peak = -Infinity;
    for (let i = start; i <= last; i++) {
      const { load } = at(i);
      if (load) {
        values.push(load[side]);
        peak = Math.max(peak, load.bodyWeights);
      } else missingFrames.push(frame(i));
    }
    // A single sample cannot establish a transfer trajectory in time.
    const complete = !missingFrames.length && values.length >= 2;
    const sample = (u: number) => {
      const p = u * (values.length - 1),
        i = Math.floor(p);
      return round(values[i] + (values[i + 1] - values[i]) * (p - i));
    };
    let halfFrame: number | null = null;
    if (complete) {
      if (values[0] === 0.5) halfFrame = frame(start);
      for (let j = 1; j < values.length && halfFrame === null; j++) {
        const a = values[j - 1],
          b = values[j];
        if (a < 0.5 && b >= 0.5) halfFrame = frame(start + j - 1 + (0.5 - a) / (b - a));
      }
    }
    result.push({
      side: side === 'l' ? 'left' : 'right',
      from: frame(start),
      to: frame(last),
      wraps: last >= n,
      durationMs: round(((last - start) * 1000) / (fps * sub)),
      sampleCount: last - start + 1,
      complete,
      missingFrames,
      halfFrame,
      arrivingFraction: complete
        ? { early: sample(0.2), middle: sample(0.5), late: sample(0.8) }
        : null,
      peakBodyWeights: complete ? round(peak) : null,
    });
  }
  return result;
}

/** Quantify the standing side of a start/stop separately from the
 * single-foot transfer. The endpoint has no two-sided acceleration.
 * Use the adjacent 160 ms, or half the span for a short contact. */
export function standingLoads(rows: SupportSample[], fps: number, sub: number) {
  const n = rows.length - 1;
  function read(edge: 'start' | 'finish') {
    const at = (i: number) => (edge === 'start' ? i : n - i);
    let count = 0;
    while (count <= n && rows[at(count)].support === 'both') count++;
    if (count < 3 || count > n) return;
    const neighbor = rows[at(count)].support;
    if (neighbor !== 'l' && neighbor !== 'r') return;
    const samples = Math.min(Math.max(2, Math.round(0.16 * fps * sub)), Math.ceil(count / 2));
    let left = 0,
      right = 0;
    const missingFrames: number[] = [];
    for (let i = 1; i <= samples; i++) {
      const { load } = rows[at(i)];
      if (!load) missingFrames.push(round(at(i) / sub));
      else {
        left += load.l;
        right += load.r;
      }
    }
    const span = (a: number, b: number) => ({
      from: round(Math.min(at(a), at(b)) / sub),
      to: round(Math.max(at(a), at(b)) / sub),
    });
    return {
      ...span(0, count - 1),
      window: span(1, samples),
      sampleCount: samples,
      complete: !missingFrames.length,
      missingFrames: missingFrames.sort((a, b) => a - b),
      meanFraction: missingFrames.length
        ? null
        : {
            l: round(left / samples),
            r: round(right / samples),
          },
    };
  }
  const start = read('start'),
    finish = read('finish');
  return start || finish
    ? { ...(start ? { start } : {}), ...(finish ? { finish } : {}) }
    : undefined;
}

import { MathUtils } from 'three';
import type { Route } from './overgroundFeet';
import { smooth } from './worldTracks';

// Rounded medians derived from two synchronized plates, Horst et al.
// (2019, CC BY 4.0). See docs/MECHANICS.md for timing and normalization.
// Only timing is prescribed. The contact solve still decides how forces
// can be distributed and rejects requests outside the support patches.
const share = [0, 0.219, 0.353, 0.418, 0.476, 0.559, 0.671, 0.788, 0.874, 0.931, 1];
const overlap = [1.107, 1.31, 1.454, 1.416, 1.298, 1.175, 1.087, 1.04, 1.05, 1.075, 1.07];
const single = [
  1.07, 1.126, 1.15, 1.103, 1.023, 0.934, 0.85, 0.777, 0.727, 0.709, 0.716, 0.736, 0.774, 0.823,
  0.901, 0.988, 1.084, 1.164, 1.194, 1.18, 1.107,
];
const { clamp, lerp } = MathUtils;
function table(curve: number[], t: number) {
  const n = curve.length - 1,
    x = clamp(t, 0, 1) * n,
    k = Math.min(n - 1, Math.floor(x));
  return lerp(curve[k], curve[k + 1], x - k);
}
export const heelShare = (u: number) => table(share, u);

export function loadingCurve(route: Route, n: number, sub: number, gravity: number) {
  const amount = route.rhythm?.transfer;
  if (!amount) return;
  const out = new Array<number>(n).fill(0),
    steps = route.steps;
  for (let j = 1; j < steps.length; j++) {
    const before = steps[j - 1],
      next = steps[j];
    const span = (next.land - before.land) * sub;
    const double = (next.lift - before.land) * sub;
    const begin = (before.land - route.offset) * sub;
    const duration = span / (sub * route.fps);
    const speed = (next.toM - before.toM) / duration;
    const scale = clamp(speed / 1.44, 0.5, 1.22);
    const strength = amount * gravity * scale;
    const weight = (i: number) =>
      i < double ? table(overlap, i / double) : table(single, (i - double) / (span - double));
    // Remove the discrete mean per period. Interpolating a measured
    // force at a new step duration must not inject a net lift impulse.
    let mean = 0;
    for (let i = 0; i < span; i++) mean += weight(i) / span;
    for (let i = 0; i < span; i++) {
      const k = i + begin;
      if (k < 0 || k >= n) continue;
      const blend =
        smooth(clamp(j - 1 + i / span, 0, 1)) *
        smooth(clamp(steps.length - j - 0.5 - i / span, 0, 1));
      out[k] = strength * blend * (weight(i) - mean);
    }
  }
  return out;
}

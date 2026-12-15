import { MathUtils } from 'three';

const { clamp, lerp } = MathUtils;
// C1 interpolant with shape-preserving slopes at the extrema. Several of
// these curves have non-zero velocity at release or contact.
export function profile(curve: number[], t: number) {
  const n = curve.length - 1,
    x = clamp(t, 0, 1) * n,
    i = Math.min(n - 1, Math.floor(x)),
    u = x - i;
  const slope = (k: number) => {
    if (k === 0) return curve[1] - curve[0];
    if (k === n) return curve[n] - curve[n - 1];
    const a = curve[k] - curve[k - 1],
      b = curve[k + 1] - curve[k];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  return (
    lerp(curve[i], curve[i + 1], u * u * (3 - 2 * u)) +
    u * (1 - u) * ((1 - u) * slope(i) - u * slope(i + 1))
  );
}

// Least-squares vertical path with an acceleration cost. Suppress kinks
// when the limiting leg changes without moving either planted ankle.
// The optional third-difference penalty spreads a change of acceleration
// over the end of a stance and the start of swing. The normal matrix has
// at most three subdiagonals even with the active reach penalties.
export function fitPath(
  goals: number[],
  ceilings: number[],
  hz: number,
  penalty = 0.039,
  locked?: boolean[],
  jerkSeconds = 0,
  accelerationMps2?: number[],
) {
  const n = goals.length;
  const w = (penalty * hz) ** 4;
  const jerk = (jerkSeconds * hz) ** 6;
  let result = goals.slice();
  for (let pass = 0; pass < (accelerationMps2 ? 18 : 7); pass++) {
    const c = new Float64Array(n),
      a = new Float64Array(n),
      b = new Float64Array(n),
      d = new Float64Array(n);
    const x = goals.slice();
    for (let i = 0; i < n; i++) {
      const active = result[i] > ceilings[i] ? (accelerationMps2 ? 6000 : 200) : 0;
      const fixed = locked?.[i] ? 1e7 : 1;
      d[i] = fixed + active;
      x[i] = goals[i] * fixed + (active ? active * ceilings[i] : 0);
    }
    for (let i = 1; i < n - 1; i++) {
      d[i - 1] += w;
      d[i] += 4 * w;
      d[i + 1] += w;
      b[i] -= 2 * w;
      b[i + 1] -= 2 * w;
      a[i + 1] += w;
      if (accelerationMps2) {
        // Minimise the residual to an observed acceleration profile.
        // The unknowns are positions, so convert m/s² to a second
        // difference before adding w D2ᵀ a to the right hand side.
        const v = (w * accelerationMps2[i]) / (hz * hz);
        x[i - 1] += v;
        x[i] -= 2 * v;
        x[i + 1] += v;
      }
    }
    if (jerk)
      for (let i = 0; i < n - 3; i++) {
        // jerk * D3' D3, with D3 = [-1, 3, -3, 1]
        d[i] += jerk;
        d[i + 1] += 9 * jerk;
        d[i + 2] += 9 * jerk;
        d[i + 3] += jerk;
        b[i + 1] -= 3 * jerk;
        b[i + 2] -= 9 * jerk;
        b[i + 3] -= 3 * jerk;
        a[i + 2] += 3 * jerk;
        a[i + 3] += 3 * jerk;
        c[i + 3] -= jerk;
      }
    for (let i = 0; i < n; i++) {
      if (jerk && i > 2) {
        c[i] /= d[i - 3];
        a[i] -= c[i] * b[i - 2];
        b[i] -= c[i] * a[i - 1];
        x[i] -= c[i] * x[i - 3];
      }
      if (i > 1) {
        a[i] /= d[i - 2];
        b[i] -= a[i] * b[i - 1];
        x[i] -= a[i] * x[i - 2];
      }
      if (i > 0) {
        b[i] /= d[i - 1];
        x[i] -= b[i] * x[i - 1];
      }
      d[i] = Math.sqrt(d[i] - b[i] ** 2 - a[i] ** 2 - c[i] ** 2);
      x[i] /= d[i];
    }
    let stable = true;
    for (let i = n - 1; i >= 0; i--) {
      if (i < n - 1) x[i] -= x[i + 1] * b[i + 1];
      if (i < n - 2) x[i] -= x[i + 2] * a[i + 2];
      if (jerk && i < n - 3) x[i] -= x[i + 3] * c[i + 3];
      x[i] /= d[i];
      if (x[i] > ceilings[i] !== result[i] > ceilings[i]) stable = false;
    }
    result = x;
    if (stable) break;
  }
  return result;
}

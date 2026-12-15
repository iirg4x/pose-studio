// Cyclic counterpart of supportMotion. Remove constant travel first so
// the unknown is periodic. Eliminate rows 1..n-1 as affine functions of
// the free value at the seam, then close the remaining equation at 0.
// The final sample repeats the initial state translated by one take.
export function periodicSupport(
  height: number[],
  force: number[],
  rhs: number[],
  mass: number,
  hz: number,
  travel: number,
) {
  const n = force.length - 1;
  const value = new Float64Array(n + 1),
    slope = new Float64Array(n + 1),
    upper = new Float64Array(n);
  const diagonal = (i: number) => 2 + force[i] / (mass * height[i] * hz * hz);
  const target = (i: number) =>
    (rhs[i] - (force[i] * travel * i) / n) / (mass * height[i] * hz * hz);
  slope[0] = 1;
  for (let i = 1; i < n; i++) {
    const pivot = diagonal(i) - upper[i - 1];
    if (!(pivot > 0 && Number.isFinite(pivot))) throw Error('Invalid periodic pressure solve.');
    upper[i] = 1 / pivot;
    value[i] = (target(i) + value[i - 1]) / pivot;
    slope[i] = (slope[i - 1] + (i === n - 1 ? 1 : 0)) / pivot;
  }
  for (let i = n - 2; i > 0; i--) {
    value[i] += upper[i] * value[i + 1];
    slope[i] += upper[i] * slope[i + 1];
  }
  const pivot = diagonal(0) - slope[1] - slope[n - 1];
  if (!(pivot > 0 && Number.isFinite(pivot))) throw Error('Cannot close this support cycle.');
  value[0] = (target(0) + value[1] + value[n - 1]) / pivot;
  for (let i = 1; i < n; i++) value[i] += slope[i] * value[0] + (travel * i) / n;
  value[n] = value[0] + travel;
  return value;
}

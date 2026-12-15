import type { Curve } from '../core/curves';
import type { ControlId, Project } from '../core/model';

/** C2 natural cubic through the generated uniformly spaced keys. Independently
 * clamping every local maximum can inject a one-sample acceleration spike.
 * Hand-authored tracks and the foot contact curves are never changed here. */
export function continuousHandles(curve: Curve, periodic = false, substeps = 1, holdFlat = false) {
  const keys = curve.keys,
    n = keys.length;
  if (n < 3 || keys.some((k, i) => k.frame !== i / substeps)) return;
  const upper = new Array<number>(n),
    slope = new Array<number>(n);
  if (periodic) {
    // The last pose is the translated first pose. Solve for a common
    // tangent across that seam, including any net forward root travel.
    const last = n - 1,
      travel = keys[last].value - keys[0].value;
    const affine = new Float64Array(n);
    upper[0] = slope[0] = 0;
    for (let i = 1; i < last; i++) {
      const pivot = 4 - upper[i - 1];
      upper[i] = 1 / pivot;
      slope[i] = (3 * (keys[i + 1].value - keys[i - 1].value) - slope[i - 1]) / pivot;
      affine[i] = (-Number(i === 1) - Number(i === last - 1) - affine[i - 1]) / pivot;
    }
    for (let i = last - 2; i > 0; i--) {
      slope[i] -= upper[i] * slope[i + 1];
      affine[i] -= upper[i] * affine[i + 1];
    }
    slope[0] = slope[last] =
      (3 * (keys[1].value - keys[last - 1].value + travel) - slope[1] - slope[last - 1]) /
      (4 + affine[1] + affine[last - 1]);
    for (let i = 1; i < last; i++) slope[i] += affine[i] * slope[0];
  } else {
    for (let i = 0; i < n; i++) {
      const a = keys[Math.max(0, i - 1)],
        b = keys[Math.min(n - 1, i + 1)];
      const d = (i === 0 || i === n - 1 ? 2 : 4) - (upper[i - 1] ?? 0);
      upper[i] = 1 / d;
      slope[i] = (3 * (b.value - a.value) - (slope[i - 1] ?? 0)) / d;
    }
    for (let i = n - 2; i >= 0; i--) slope[i] -= upper[i] * slope[i + 1];
  }
  keys.forEach((k, i) => {
    // A flat shoe must remain flat over the entire contact interval.
    // A natural cubic alone can dip past a constant run at either end.
    const held =
      holdFlat && [keys[i - 1], keys[i + 1]].some((q) => q && Math.abs(q.value - k.value) < 1e-10);
    const tangent = held ? 0 : slope[i] / 3;
    k.handle = 'aligned';
    k.left = [-1 / (3 * substeps), -tangent];
    k.right = [1 / (3 * substeps), tangent];
  });
}
export function smoothBodyTracks(p: Project, ids: ControlId[], periodic = false, substeps = 1) {
  for (const id of ids) {
    if (substeps === 1 && id.startsWith('foot_')) continue;
    for (const [key, curve] of Object.entries(p.tracks[id].curves ?? {})) {
      if (curve && (substeps === 1 || curve.keys.length === p.end * substeps + 1))
        continuousHandles(
          curve,
          periodic,
          substeps,
          substeps > 1 && /^(foot|toe)_/.test(id) && /^[rq]/.test(key),
        );
    }
  }
}

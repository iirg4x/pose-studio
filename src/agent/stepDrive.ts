import { MathUtils, Vector3 } from 'three';
import { airForce } from './centroidal';
import type { Step, WalkOptions } from './footsteps';
import { range, type Settings } from './physicalModel';
import { smooth } from './worldTracks';

/** Effective stance-leg spring and damper. The control signal is a change
 * in equilibrium length at each transfer. The body follows only through
 * finite force, with weight support, velocity feedback and air resistance. */
export function strideDrive(
  cfg: Settings,
  fps: number,
  end: number,
  steps: Step[],
  op: WalkOptions,
) {
  const k = range(op.stiffnessNpm ?? 15200, 'leg stiffness', 200, 1e5);
  const c = range(op.dampingNsPm ?? 1100, 'leg damping', 0.01, 1e4);
  const { totalKg: m, gravityMps2: g, air } = cfg;
  const s = Math.max(2, cfg.substeps);
  const sub =
    s * Math.ceil(Math.max(4, 600 / fps, (12 * Math.sqrt(k / m)) / fps, (5 * c) / m / fps) / s);
  if (sub > 512) throw Error('The stance controller is too stiff for this mass.');
  const hz = fps * sub,
    dt = 1 / hz;
  const mid = steps.map((s) => (s.lift + s.land) / 2);
  const low = steps.map((s, i) => (i ? (s.lift + steps[i - 1].land) * 0.5 : s.lift * 0.75));
  low.push(MathUtils.lerp(steps.at(-1)!.land, end, 0.25));
  const advance = 0.073 * fps;
  const goal = (t: number) => {
    const f = t + advance;
    const start = low[0],
      finish = low.at(-1)!;
    const base = -0.046;
    if (f <= start) return base * smooth(MathUtils.clamp((f - advance) / (start - advance), 0, 1));
    if (f >= finish)
      return base * (1 - smooth(MathUtils.clamp((f - finish) / (end - finish), 0, 1)));
    const i = low.findIndex((x) => x > f) - 1;
    const progress =
      f <= mid[i] ? (f - low[i]) / (mid[i] - low[i]) : (low[i + 1] - f) / (low[i + 1] - mid[i]);
    return base + 0.035 * (0.5 - 0.5 * Math.cos(Math.PI * progress));
  };
  if (low[0] <= advance) throw Error('Allow time for the first weight shift.');
  const load = (t: number, y: number, v: number) => {
    const drag = airForce(new Vector3(0, v, 0), air, t).y;
    const n = Math.max(0, m * g + k * (goal(t) - y) - c * v);
    return { n, drag, a: (n + drag) / m - g };
  };
  const dense = [],
    rows = [];
  let y = 0,
    v = 0;
  for (let i = 0; i <= end * sub; i++) {
    const f = i / sub,
      r = load(f, y, v);
    if (i % (sub / s) === 0) dense.push({ y, v, ...r });
    if (i % sub === 0) rows.push(dense.at(-1)!);
    const phase = load(f + 0.5 / sub, y + v * 0.5 * dt, v + r.a * 0.5 * dt);
    y += (v + r.a * 0.5 * dt) * dt;
    v += phase.a * dt;
    if (!Number.isFinite(v) || Math.abs(y) > 0.2)
      throw Error('This spring cannot support these steps.');
  }
  if (rows.some((r) => r.n < 0.05 * m * g))
    throw Error('The requested steps would lose contact. Allow more time.');
  return { rows, dense, hz, k, c };
}

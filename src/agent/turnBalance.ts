import { Vector3 } from 'three';
import { reaction } from './centroidal';
import { distribute } from './contactForces';
import { supportMotion } from './drivenBalance';
import type { Observation } from './motionObservations';
import { periodicSupport } from './periodicSupport';
import type { Settings } from './physicalModel';

// A twisting load at the sole can be relieved by allowing the rib cage and
// swinging arms to yield. Use the current arm configuration, including its
// contribution to the moment of inertia, at every individual sample.
function upperInertia(row: Observation) {
  const radius2 = (a: Vector3) => a.x * a.x + a.z * a.z;
  const axis = row.segments.find((s) => s.id === 'thorax')?.origin ?? row.com;
  let inertia = 0;
  for (const q of row.segments) {
    const fraction =
      q.id === 'thorax'
        ? 0.75
        : q.id === 'abdomen'
          ? 0.18
          : /^(upperarm|lowerarm|hand)_/.test(q.body ?? q.id)
            ? 1
            : 0;
    if (!fraction) continue;
    const r2 =
      radius2(q.center.clone().sub(axis)) +
      radius2(q.radius) +
      (q.section ? radius2(q.section[0]) + radius2(q.section[1]) : 0);
    inertia += fraction * q.kg * r2;
  }
  return inertia;
}

// Solve (k - I * D²) d = measured free moment for a compliant axial
// correction d. Its angular acceleration offsets the rapid part of the
// demand. Low frequencies retain the intended turn. The support solve
// recomputes the motion, pressure and air loads after applying the change.
export function turnBalance(
  rows: Observation[],
  cfg: Settings,
  hz: number,
  travel?: Vector3,
  mode: 'balance' | 'release' | 'residual' | 'contact' = 'balance',
) {
  const last = rows.length - 1;
  const relieve = mode !== 'balance';
  const rhs = rows.map((r, i) => {
    if (i === last || (!i && !travel)) return 0;
    const a = rows[i ? i - 1 : last - 1];
    const w = reaction(a, r, rows[i + 1], hz, cfg, i ? undefined : travel?.clone().negate());
    const yaw = w.yaw ?? 0;
    if (!relieve || !w.cop || !r.support.length) return yaw;
    if (mode === 'contact') {
      // Keep the intended turn wherever the contact can carry the
      // extra momentum. Search the same friction cones as the final
      // audit for a feasible moment at the measured centre of pressure.
      const { cop, force } = w;
      const feasible = (fraction: number) =>
        distribute(r.supportBySide, { cop, force, yaw: yaw * fraction }, cfg.friction).status ===
        'solved';
      // Leave a gradual reserve on neighbouring near-capacity
      // samples. Otherwise the reaction simply moves one frame.
      if (feasible(1.25) || !feasible(0)) return 0;
      let low = 0,
        high = 1.25;
      for (let j = 0; j < 7; j++) {
        const mid = (low + high) / 2;
        if (feasible(mid)) low = mid;
        else high = mid;
      }
      return yaw * (1 - 0.8 * low);
    }
    // Keep the intended turn unless a small contact patch is overloaded.
    // Reserve part of the available friction for horizontal acceleration.
    const radius = Math.max(...r.support.map((q) => q.distanceTo(w.cop!)));
    const shear = Math.hypot(w.force.x, w.force.z);
    const available = Math.max(0, cfg.friction * w.force.y - shear);
    const reserve = 0.24 * Math.min(0.18, radius) * available;
    return Math.sign(yaw) * Math.max(0, Math.abs(yaw) - reserve);
  });
  if (travel) rhs[last] = rhs[0];
  const inertia = rows.map((q) => Math.max(0.001 * cfg.totalKg, upperInertia(q)));
  // Allow a longer response when the first pass still leaves an
  // unresolved load. Re-solve contact forces after applying the twist.
  const frequency = mode === 'contact' ? 4.2 : mode === 'residual' ? 3.6 : relieve ? 6.4 : 4.8;
  const spring = inertia.map((i) => i * (Math.PI * 2 * frequency) ** 2);
  const result = travel
    ? periodicSupport(inertia, spring, rhs, 1, hz, 0)
    : supportMotion(inertia, spring, rhs, 1, hz);
  // Scale the response as a whole. Clipping individual samples creates
  // a corner in the angular trajectory and an artificial torque spike.
  const peak = result.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  const gain = Math.min(relieve ? 0.95 : 0.85, 0.025 / Math.max(1e-12, peak));
  return Float64Array.from(result, (x) => x * gain);
}

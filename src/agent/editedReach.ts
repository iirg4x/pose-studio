import { fitPath } from './gaitFit';
import type { Observation } from './motionObservations';
import { sides, type Side } from './physicalModel';

const origin = (row: Observation, name: string) => row.segments.find((q) => q.id === name)!.origin!;

// A new motion above the waist can pull the loaded knee across the IK
// boundary while the nominal centre of mass stays at the same height.
// Preserve the existing ankle paths and tiny authored bends. Keep a
// little remaining flexion when reaching for a previously bent pose.
function limit(row: Observation, side: Side) {
  const hip = origin(row, 'thigh_' + side),
    knee = origin(row, 'calf_' + side),
    ankle = row.feet[side];
  const a = hip.distanceTo(knee),
    b = knee.distanceTo(ankle);
  const reach2 = Math.max(
    hip.distanceToSquared(ankle),
    a * a + b * b + 2 * a * b * Math.cos(Math.PI / 30),
  );
  return (next: Observation) => {
    const v = origin(next, 'thigh_' + side)
      .clone()
      .sub(ankle);
    const available = Math.sqrt(Math.max(0, reach2 - v.x * v.x - v.z * v.z));
    return next.com.y - row.com.y + 0.84 * (available - v.y);
  };
}

export function editedReach(original: Observation[], floor: number, hz: number) {
  const bounds = original.map((row) => sides.map((s) => limit(row, s)));
  const ceilings = (rows: Observation[]) =>
    rows.map((r, i) => Math.min(bounds[i][0](r), bounds[i][1](r)));
  const base = original.map((r) => r.com.y - floor),
    zeros = base.map(() => 0);
  return {
    exceeded: (rows: Observation[]) => ceilings(rows).some((x) => x < -0.0003),
    adjust: (rows: Observation[]) => {
      // Smooth the displacement, not the existing rise and fall. This
      // retains the vertical acceleration of the walk outside the edit.
      const delta = fitPath(zeros, ceilings(rows), hz, 0.075, undefined, 0.021);
      return base.map((h, i) => h + Math.min(0, delta[i]));
    },
  };
}

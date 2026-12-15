import { MathUtils } from 'three';
import { shoePose, type SoleGoal } from './bodyAuthoring';
import { round, type Shoes } from './contactGeometry';
import { fitPath } from './gaitFit';
import type { massTargets } from './massTargets';
import type { Observation } from './motionObservations';
import { sides, type Side } from './physicalModel';
import type { PoseSampler } from './poseSampler';
import { smooth } from './worldTracks';

const { clamp } = MathUtils;

// Near extension, a submillimetre change in hip-to-ankle distance can
// produce a sharp change in knee velocity. Fit the bend of the actual
// two links after the height solve, then invert the heel pivot to match.
// This changes neither the strike frame nor the position of the heel.
export function settleHeel(
  sampler: PoseSampler,
  shoes: Shoes,
  fit: ReturnType<typeof massTargets>,
  feet: Record<Side, SoleGoal>[],
  hz: number,
  cycle: boolean,
  amount: number,
  smoothing = 0,
) {
  const rows = fit.rows;
  let maximum = 0;
  for (const side of sides) {
    const contour = shoes[side].contour;
    const joint = (r: Observation, bone: string) =>
      r.segments.find((q) => q.id === bone + '_' + side)!.origin!;
    const hip = rows.map((r) => joint(r, 'thigh'));
    const knee = rows.map((r) => joint(r, 'calf'));
    const ankle = rows.map((r) => r.feet[side]);
    const a = hip[0].distanceTo(knee[0]),
      b = knee[0].distanceTo(ankle[0]);
    const bend = hip.map((q, i) => knee[i].clone().sub(q).angleTo(ankle[i].clone().sub(knee[i])));
    // Pad both edges with the adjoining period, excluding the duplicate
    // endpoint. Both penalties use seconds, independent of key density.
    const pad = cycle ? Math.min(rows.length - 1, Math.ceil(hz * 0.38)) : 0;
    const window = pad ? [...bend.slice(-1 - pad, -1), ...bend, ...bend.slice(1, pad + 1)] : bend;
    const filtered = fitPath(
      window,
      window.map(() => Infinity),
      hz,
      0.016 + 0.003 * smoothing,
      undefined,
      0.014 + 0.003 * smoothing,
    );
    for (let i = 0; i < rows.length; i++) {
      const goal = feet[i][side],
        pitch = goal.pitch;
      if (pitch >= 0) continue;
      const blend =
        (contour ? Math.min(1, 1.03 * amount) : 0.94 * amount) * smooth(clamp(-pitch / 12, 0, 1));
      const target = bend[i] + blend * (filtered[pad + i] - bend[i]);
      const reachSq = a * a + b * b + 2 * a * b * Math.cos(target);
      const leg = ankle[i].clone().sub(hip[i]);
      // Evaluate the same sole as the authoring rig. A pivot on a
      // swinging shoe is virtual. Preserve its existing height and path.
      const pivot = (degrees: number) =>
        shoePose(sampler.rig, shoes, side, { ...goal, pitch: degrees, swingAnkle: undefined });
      const base = pivot(pitch).ankle;
      const lengthSq = (degrees: number) => pivot(degrees).ankle.sub(base).add(leg).lengthSq();
      // Two bounded Newton steps, within the heel portion of the roll.
      // The rounded heel has a shorter lever arm under the ankle.
      const radius = Math.min(contour ? 5.9 : 3.3, -pitch * 0.55);
      let angle = pitch;
      for (let j = 0; j < 2; j++) {
        const d = lengthSq(angle),
          slope = (lengthSq(angle + 0.04) - d) / 0.04;
        if (Math.abs(slope) < 0.0001) break;
        angle = clamp(angle + (reachSq - d) / slope, pitch - radius, pitch + radius);
      }
      if (Math.abs(pitch - angle) < 1e-6) continue;
      maximum = Math.max(maximum, Math.abs(pitch - angle));
      const finish = pivot(angle);
      goal.pitch = angle;
      goal.swingAnkle?.add(finish.ankle.clone().sub(base));
      fit.moveFoot(i, side, goal.swingAnkle ?? finish.ankle, finish.q);
    }
  }
  return round(maximum);
}

import { Euler, MathUtils, Quaternion } from 'three';
import type { V3 } from '../core/model';
import type { Staging } from './bodyAuthoring';
import { smooth } from './worldTracks';

const { degToRad, radToDeg, lerp, clamp } = MathUtils;
const rotation = (x: number, y: number, z: number) =>
  new Quaternion().setFromEuler(new Euler(degToRad(x), degToRad(y), degToRad(z), 'YXZ'));
const angles = (q: Quaternion): V3 => {
  const a = new Euler().setFromQuaternion(q, 'YXZ');
  return [radToDeg(a.x), radToDeg(a.y), radToDeg(a.z)];
};
export interface TrunkPhase {
  phase: number;
  strength: number;
  gain: number;
  lean: number;
  opening?: { yaw: number; bank: number };
}

// Phase is measured from right heel contact. The left step reverses
// the sign of yaw and lateral bend, but repeats the sagittal motion.
// Rounded periodic fits are based on the level-walking development
// sample described in docs/MECHANICS.md. They specify directions in
// the walker's frame. The later pressure solve can still change twist.
export function trunkFollow(
  rows: Staging[],
  motion: TrunkPhase[],
  amount: number,
  fps: number,
  reach: number,
) {
  const n = Math.ceil(0.095 * fps);
  for (let i = 0; i < rows.length; i++) {
    const { phase, gain, strength, opening } = motion[i];
    const weight = amount * smooth(clamp(1.22 * strength, 0, 1));
    if (!weight) continue;
    const row = rows[i],
      links = row.vertebrae!;
    // Keep slow acceleration and braking in the forward lean. Smooth
    // the junction between successive local pace envelopes.
    let base = 0,
      total = 0;
    for (let j = -n; j <= n; j++) {
      if (!motion[i + j]) continue;
      const k = 1 + Math.cos((Math.PI * j) / (n + 0.5));
      total += k;
      base += k * motion[i + j].lean;
    }
    base /= total;
    const w = phase * 2 * Math.PI;
    const arc = (k: number, a: number, b: number) =>
      gain * (a * Math.cos(k * w) + b * Math.sin(k * w));
    const pitch = base + arc(2, 0.7, -0.52) + arc(4, 0.38, -0.1) + arc(6, 0.05, 0.11);
    const yaw =
      arc(1, lerp(-2.33, -2.03, reach), lerp(1.39, 1.3, reach)) +
      arc(3, 0.21, -0.23) +
      arc(5, 0.13, 0.09) +
      (opening?.yaw ?? 0);
    const bank = arc(1, 1.61, 1.56) + arc(3, -0.21, -0.03) + (opening?.bank ?? 0);
    const lean = base + arc(2, 0.45, -0.65) + arc(4, 0.41, -0.13) + arc(6, 0.1, 0.18);
    const side = arc(1, 0.79, 0.8 - 0.05 * reach) + arc(3, -0.27, 0.15);
    const hips = rotation(row.hipPitch!, row.hipYaw, row.hipBank);
    const ribs = rotation(pitch, yaw, bank);
    // Change the bowed centreline independently of the rib direction.
    // The first three segments cover a shorter height than the last two.
    const pitchArc = lean - lerp(row.hipPitch!, pitch, 0.75);
    const sideArc = side - lerp(row.hipBank, bank, 0.75);
    let previous = hips;
    for (let j = 0; j < 5; j++) {
      const t = [0.39, 0.64, 0.85, 1, 1][j];
      const flex = [2.35, 2.9, 1.48, 0, 0][j];
      const q = hips.clone().slerp(ribs, t);
      if (j < 3) q.premultiply(rotation(pitchArc * flex, 0, sideArc * flex));
      if (j === 4) q.premultiply(rotation(0, arc(1, 0.12, -0.59), arc(1, -0.36, -0.43)));
      const relative = previous.clone().invert().multiply(q);
      links[j] = angles(rotation(...links[j]).slerp(relative, weight));
      previous = q;
    }
    row.collarSwing = lerp(0.11, 0.058, weight);
    // Aim the head in the walking frame and solve the relative neck
    // rotation. A rapid hip release must not flick the face sideways.
    const head = rotation(
      -1.46 + 0.12 * (base - 3.1) + arc(2, 0.2, -1.14) + arc(4, 0.06, 0.24),
      arc(1, -1.27, 0.38) + arc(3, -0.11, 0),
      arc(1, 0.75, 0.77) + arc(3, 0.15, -0.41),
    );
    const neck = angles(previous.invert().multiply(head));
    for (let k = 0; k < 3; k++) row.gaze![k] = lerp(row.gaze![k], neck[k] / 0.88, weight);
  }
}

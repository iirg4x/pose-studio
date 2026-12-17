import { MathUtils, type Vector3 } from 'three';
import type { SoleGoal } from './bodyAuthoring';
import { rollPhase } from './footRoll';
import { profile } from './gaitFit';
import { arc } from './worldTracks';

// Normalized timing informed by forward starts in Leeuwis et al. (2026),
// experiment 2, doi:10.34894/RAWEHM. See docs/MECHANICS.md for selection,
// transformations and limitations. These are authoring targets, never a
// replacement for the solved pressure or measured pose in an audit.
const { lerp, smoothstep } = MathUtils;

/** Briefly load the stepping side and press back before transferring to
 * the other foot. Reflect for the other lead and scale to the actual base.
 * Start stays fixed for a requested standing interval. */
export function transferFromRest(
  point: Vector3,
  start: Vector3,
  supportX: number,
  phase: number,
  strength: number,
) {
  const sweep = profile(
    [0, 0.012, 0.026, 0.038, 0.034, 0.017, -0.004, -0.055, -0.1, -0.12, -0.134],
    phase,
  );
  const retreat = profile(
    [0, -0.007, -0.024, -0.046, -0.06, -0.065, -0.06, -0.05, -0.033, -0.023, -0.018],
    phase,
  );
  point.x = lerp(point.x, start.x + ((supportX - start.x) * sweep) / -0.134, strength);
  point.z = lerp(point.z, start.z + retreat, strength);
}

/** Roll forward under the stance foot after the first release. */
export function initialSupport(
  point: Vector3,
  start: Vector3,
  supportX: number,
  phase: number,
  strength: number,
) {
  const shift = profile(
    [-0.018, -0.012, -0.007, 0.002, 0.016, 0.032, 0.045, 0.059, 0.073, 0.082, 0.089],
    phase,
  );
  point.x = lerp(point.x, supportX, strength);
  point.z = lerp(point.z, start.z + shift, strength);
}

/** The second heel rises gradually through the first landing. Keep the
 * inflection aligned to heel strike even at a different step cadence. */
export function trailingHeel(
  second: boolean,
  frame: number,
  release: number,
  land: number,
  lift: number,
) {
  const t = rollPhase(frame, release, land, lift);
  return profile(
    second
      ? [0, 0.005, 0.021, 0.06, 0.127, 0.216, 0.36, 0.599, 1]
      : [0, 0.01, 0.055, 0.126, 0.219, 0.33, 0.48, 0.7, 1],
    t,
  );
}

/** Pitch around the ball first. The shoe is facing down as it leaves,
 * levels late in the swing and arrives on its heel. */
export function firstRoll(g: SoleGoal, u: number, strength: number, leave: number) {
  g.pitch = lerp(g.pitch, profile([16, 20, 21, 18, 12, 6, 0, -7, -12, -15, -16], u), strength);
  g.toePitch = lerp(g.toePitch!, -leave * (1 - smoothstep(u, 0, 0.66)), strength);
  if (g.swingYaw !== undefined) g.swingYaw *= 1 - 0.9 * strength;
  if (g.bank !== undefined) g.bank *= 1 - 0.9 * strength;
}

/** A first step begins with both feet at rest. A repeating swing has
 * already brought the heel far forward relative to the planted toes.
 * Use separate lateral and forward clocks. Bound lift against the actual
 * articulated sole after pitching it, including any requested clearance. */
export function firstFlight(
  ankle: Vector3,
  a: Vector3,
  b: Vector3,
  level: number,
  min: number,
  clearance: number,
  u: number,
  strength: number,
) {
  // Let the knee carry the shoe. Finishing the forward travel early
  // straightens the leg in the air and makes it fold again before load.
  const along = profile([0, 0.034, 0.096, 0.188, 0.304, 0.439, 0.58, 0.714, 0.833, 0.923, 1], u);
  const side = profile([0, 0.15, 0.4, 0.65, 0.8, 0.85, 0.86, 0.88, 0.9, 0.945, 1], u);
  ankle.z = lerp(ankle.z, lerp(a.z, b.z, along), strength);
  ankle.x = lerp(ankle.x, lerp(a.x, b.x, side), strength);
  const goal = profile(
    [
      a.y,
      level + 0.054,
      level + 0.06,
      level + 0.056,
      level + 0.043,
      level + 0.029,
      level + 0.019,
      level + 0.016,
      level + 0.016,
      level + 0.009,
      b.y,
    ],
    u,
  );
  const low = min + clearance * profile([0, 0.64, 1, 0.91, 0.8, 0.65, 0.45, 0.35, 0.3, 0.22, 0], u);
  ankle.y = lerp(ankle.y, 0.5 * (goal + low + Math.hypot(goal - low, 0.006 * arc(u))), strength);
}

/** Give the stepping knee room to yield before heel rise and again as
 * the leg reaches forward. A smooth pulse in physical time lets the
 * height solver lower the pelvis while respecting both shoe contacts.
 * These are reach objectives in degrees, never edits to the joint rules. */
export function openingBend(frame: number, lift: number, land: number, fps: number) {
  const pulse = (mark: number, lead: number, width: number) =>
    Math.max(0, 1 - (((frame - mark) / fps + lead) / width) ** 2) ** 3;
  return Math.max(9.5 * pulse(lift, 0.168, 0.19), 11 * pulse(land, 0.037, 0.17));
}

/** On the back foot, allow pitch to keep increasing after toe-off.
 * Cutting straight to a cruising swing can force a fast extension
 * reversal on the leg that supported the first landing. */
export function followRoll(
  g: SoleGoal,
  u: number,
  strength: number,
  leave: number,
  strike: number,
  peelShare: number,
  second: boolean,
) {
  const pitch = second
    ? [leave, leave + 12, leave + 10, leave + 3, 40, 28, 15, 1, -10, -18, -strike]
    : [leave, leave + 11, leave + 13, leave + 8, 45, 32, 18, 5, -9, -19, -strike];
  g.pitch = lerp(g.pitch, profile(pitch, u), strength);
  g.toePitch = lerp(
    g.toePitch!,
    -leave * (1 - peelShare) * (1 - smoothstep(u, 0, second ? 0.57 : 0.75)),
    strength,
  );
}

/** Shoulder excursion while walking speed builds. The landmarks are
 * preparation, first heel-down and opposite heel-down, not seconds. */
export function joiningSwing(lead: boolean, phase: number) {
  const rear = [
    0, 0, 0.5, 1.7, 2.7, 2.8, 2.5, 1.6, 0.6, 0.2, -1.5, -3.6, -3, -2.4, -3, -3, -2, 0, 0, 0, 0,
  ];
  const front = [0, 0, 0, 0, 0, 0, -0.4, -0.5, 0, 0.5, 1, 0.8, -2.4, -5, -7, -7, -3, 0, 0, 0, 0];
  // A shorter return is shared between elbow and shoulder. Rotating
  // only the upper arm can put the hand in the right place while the
  // elbow hardly bends, followed by a catch on the second swing.
  const elbow = lead
    ? [1, 1, 1, 1.3, 2.5, 6, 8.5, 8.1, 6.7, 5.8, 4, 3, 2.4, 2, 2, -1, -7, -11, -6, 0, 0]
    : [0.8, 0.8, 0.8, 1.5, 2.2, 3, 4, 5, 5, 5, 4.3, 4, 3, 2, 0.2, -3, -3, -2, -1, 0, 0];
  const bend = profile(elbow, 0.5 * phase);
  return { bend, swing: profile(lead ? rear : front, 0.5 * phase) - 0.46 * bend };
}

/** Corrections to the periodic controller, in degrees. The stepping
 * side of the pelvis rises while the shoulders stay nearly level. Turn
 * the rib cage independently, before adding follow-through or acting.
 * The same landmarks as joiningSwing span the first two steps. */
export function openingRotation(left: boolean, phase: number, strength: number) {
  const amount = (left ? 1 : -1) * strength;
  const arc = (points: number[]) => amount * profile(points, 0.5 * phase);
  return {
    hipYaw: arc([
      0, -0.1, -0.3, -0.07, 0.5, 0.68, 0.6, 0.45, 1.5, 3.2, 3.9, 3.7, 2.7, 1.75, 1.6, 0.9, -0.45,
      -1.5, -0.7, 0, 0,
    ]),
    hipBank: arc([
      0, 0.1, 0.2, 0.2, -0.2, -0.3, 0.19, 1.28, 1.9, 2.35, 1.86, 1.12, 1.28, 1.24, 1, 0.85, 0.34, 0,
      0, 0, 0,
    ]),
    yaw: arc([
      0, -0.4, -0.8, -1.1, -1.3, -0.65, 0.89, 1.2, 1.1, 0.65, 0.52, 0.34, 0.46, 1.1, 0.86, 0.3,
      -0.6, -0.7, -0.24, 0, 0,
    ]),
    bank: arc([
      0, 0.2, 0.3, 0.2, 0, 0.2, 0.25, 0.5, 0.7, 0.9, 0.95, 0.95, 1.1, 1.2, 1.05, 0.52, 0.13, 0.05,
      0, 0, 0,
    ]),
  };
}

/** Let the pelvis keep descending into the first load exchange. A
 * compact C2 displacement gives a short deceleration and recovery.
 * Add its exact discrete acceleration to the loading objective too.
 * The signed increments telescope to zero net impulse. The reach,
 * pressure and force solves still determine the attainable motion. */
export function acceptFirstStep(
  targets: { dip: number }[],
  acceleration: number[] | undefined,
  land: number,
  otherLift: number,
  hz: number,
  amount: number,
) {
  const center = land + 0.38 * (otherLift - land);
  const width = 0.165 * hz;
  const at = (index: number) =>
    0.004 * amount * Math.max(0, 1 - ((index - center) / width) ** 2) ** 3;
  const first = Math.max(1, Math.floor(center - width));
  const last = Math.min(targets.length - 2, Math.ceil(center + width));
  for (let i = first; i <= last; i++) {
    const dip = at(i);
    targets[i].dip += dip;
    if (acceleration) acceleration[i] += (2 * dip - at(i - 1) - at(i + 1)) * hz * hz;
  }
}

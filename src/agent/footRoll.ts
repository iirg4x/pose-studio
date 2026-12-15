import { MathUtils } from 'three';
import { smooth } from './worldTracks';
import type { SoleGoal } from './bodyAuthoring';

const { clamp, lerp } = MathUtils;

// Fitted on the authoring skeleton against level walking markers and
// force plates. Use landing distance to vary the response continuously.
// The model has two rigid shoe links. The heel and ball offsets differ
// from the recorded markers, so these are control offsets, not measured
// angles or permitted anatomical ranges. See docs/MECHANICS.md.
const toeSeconds = 0.035;

/** Put the opposite heel strike at half phase without changing the
 * angular velocity there. The incoming and outgoing intervals can
 * differ by several samples, especially at 24 fps. Join two monotone
 * cubics at their shared physical-time slope 1 / (lift - release). */
export function rollPhase(frame: number, release: number, land: number, lift: number) {
  const a = land - release,
    b = lift - land;
  if (frame <= land) {
    const u = (frame - release) / a;
    return 0.5 * (u + ((2 * a) / (a + b) - 1) * u * u * (u - 1));
  }
  const u = (frame - land) / b;
  return 0.5 + 0.5 * (u + ((2 * b) / (a + b) - 1) * u * (1 - u) ** 2);
}
export function rollTiming(
  nominal: number,
  response: number,
  strength: number,
  hz: number,
  trunkFollow = 0,
  placement = 0,
) {
  // A quick toe release needs several samples for its curvature. Taper
  // its contribution on coarser clips instead of aliasing it into a
  // single key. This does not change contacts, timing or audit rates.
  const resolution = smooth(clamp((hz * toeSeconds - 0.5) / 2.5, 0, 1));
  const amount = response * strength * resolution * smooth(clamp((nominal - 0.535) / 0.105, 0, 1));
  const reach = smooth(clamp((nominal - 0.68) / 0.077, 0, 1));
  const blend = (a: number, b: number) => lerp(a, b, reach);
  // A smoother pelvis changes how far the thigh must extend at
  // touch-down. Pair the rotation with the leg reach and toe release.
  // The same contact clock drives both, even as the step length varies.
  const follow = amount * trunkFollow;
  // At 60 samples/s there are only two intervals in a quick release.
  // Give the heel a longer roll and keep some flexion available as
  // weight arrives. Fade this out once the samples resolve the arc.
  const coarse = placement * strength * (1 - MathUtils.smoothstep(hz, 60, 120));
  return {
    coarse,
    amount,
    reach,
    follow,
    strike: blend(1.7, 2.5) + trunkFollow * 2.4 - 2.8 * coarse,
    rise: blend(-0.35, 1.7) - trunkFollow * 1.3 * (1 - reach),
    leave: 1.5 * reach,
    release: trunkFollow * blend(-2.6, -1.5),
    peel: 0.23 - trunkFollow * blend(-0.075, 0.16),
    settle: blend(0.16, 0.28) + trunkFollow * 0.21 - 0.34 * coarse,
    recovery: blend(0.003, 0.019) + trunkFollow * blend(0.006, 0.008),
    releaseSeconds: lerp(toeSeconds, blend(0.057, 0.04), follow),
    releaseStart: 0.32 + follow * blend(0.019, 0.012),
    horizontalSeconds: lerp(0.031, blend(0.039, 0.037), follow),
    verticalSeconds: lerp(0.026, blend(0.029, 0.028), follow),
    jerkSeconds: lerp(0.016, blend(0.018, 0.014), follow),
    hipYaw: blend(0.08, 0.41),
    hipBank: blend(0.35, 0.94),
    releaseBank: blend(0.21, 0.45),
    // Rotation of the ribcage lags the advancing hip. Only the odd
    // harmonics change sign on the opposite contact. The trunk filter
    // and final support solve still act on this movement.
    ribYaw: (w: number) =>
      amount *
      (1.62 * Math.cos(w) + 0.36 * Math.sin(w) + 0.95 * Math.cos(3 * w) - 0.24 * Math.sin(3 * w)),
    ribBank: (w: number) => amount * (-0.24 * Math.cos(w) + 0.22 * Math.sin(w)),
    reserve: amount * blend(1.08, 1.32) + follow * 0.6 * (1 - reach),
    smoothing: amount * blend(0.008, 0.012),
    // Bias the height objective, in metres. Both leg reach and the
    // ground-reaction target still constrain the final motion.
    drop: (phase: number) =>
      amount *
      0.001 *
      (blend(0.85, 1.6) +
        trunkFollow * blend(0.8, 3) -
        (blend(4, 7) + trunkFollow * blend(1.16, 4.6)) * Math.cos(phase) -
        (reach + trunkFollow * blend(1.3, 2.4)) * Math.sin(phase) +
        (blend(3.5, 3) + trunkFollow * blend(1.5, 2.6)) * Math.cos(2 * phase) -
        (blend(4, 5) + trunkFollow * blend(1.5, 2.6)) * Math.sin(2 * phase)),
  };
}

// Smooth a fixed interval of time around material contact. Changing
// the filter width from sample to sample can bend the knee, then extend
// it again as the heel takes weight. Taper just the blend at the ends.
export function contactRoll(
  targets: SoleGoal[],
  source: number[][],
  center: number,
  hz: number,
  landing: boolean,
  amount: number,
  releaseSeconds = toeSeconds,
  releaseWindow = 0.065,
  landingSeconds = 0.016,
) {
  if (!amount) return;
  const seconds = landing ? landingSeconds : releaseSeconds;
  const support = Math.max(1.5, seconds * hz);
  const wings = Math.ceil(support) - 1;
  const window = Math.max(
    1,
    Math.round(Math.max(landing ? 0.065 : releaseWindow, 2 * seconds) * hz),
  );
  for (
    let i = Math.max(0, center - window + 1);
    i < Math.min(targets.length, center + window);
    i++
  ) {
    const strength = amount * smooth(clamp(2 - (2 * Math.abs(i - center)) / window, 0, 1));
    let pitch = 0,
      toe = 0,
      total = 0;
    for (let j = -wings; j <= wings; j++) {
      if (!source[i + j]) continue;
      const w = 1 + Math.cos((Math.PI * j) / support);
      pitch += w * source[i + j][0];
      toe += w * source[i + j][1];
      total += w;
    }
    const foot = targets[i];
    foot.pitch = lerp(foot.pitch, pitch / total, strength);
    foot.toePitch = lerp(foot.toePitch ?? 0, toe / total, strength);
  }
}

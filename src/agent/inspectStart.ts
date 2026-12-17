import { MathUtils, Vector3 } from 'three';
import { round } from './contactGeometry';
import type { gaitSamples } from './inspectGait';
import type { Settings, Side } from './physicalModel';
import type { WalkStart } from './startOfWalk';

type Rows = ReturnType<ReturnType<typeof gaitSamples>['read']>;
type Frame = Rows[number];

// Review prompts for a forward start. Most are rounded outer percentiles from the
// forward subset of Leeuwis et al. (2026), doi:10.34894/RAWEHM. See
// MECHANICS.md for the selection, marker differences and units. Stylized
// movement, other rigs and tasks can depart from these observations.
// earlyRise checks event order only, independent of any percentile.
const prompts = [
  ['littleTransfer', 'shiftMm', 42.5, 'pelvis', 'mm', 'below'],
  ['littleSettle', 'dropMm', 18.4, 'pelvis', 'mm', 'below'],
  ['earlyRise', 'lowPointMs', 0, 'pelvis', 'ms', 'below'],
  ['earlyThrust', 'pickupMps2', 14.8, 'foot', 'm/s^2', 'above'],
  ['earlyRebend', 'kneeReboundDeg', 2.2, 'calf', 'deg', 'above'],
  ['lowHeel', 'heelAtLiftMm', 8.3, 'foot', 'mm', 'below'],
  ['unevenSupport', 'stanceExcursionDeg', 8.7, 'calf', 'deg', 'above'],
  ['earlyPushOff', 'backPitchDeg', 17.1, 'foot', 'deg', 'above'],
] as const;

/** Measure from FK and declared events, including reopened or hand-edited
 * takes. All distances and velocities are relative to the ground. */
export function inspectStart(
  event: WalkStart | undefined,
  rows: Rows,
  sub: number,
  fps: number,
  cfg: Settings,
) {
  if (!event) return;
  const ground = new Vector3(...cfg.groundVelocity);
  const { side, lift, land } = event;
  const support = side === 'l' ? 'r' : 'l';
  const at = (f: number) => rows[Math.round(f * sub)];
  const begin = at(event.from),
    off = at(lift),
    strike = at(land);
  const yaw = MathUtils.degToRad(begin.rootYaw);
  const forward = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const across = new Vector3(forward.z, 0, -forward.x).multiplyScalar(side === 'l' ? -1 : 1);
  const sample = (row: Frame, value: number) => ({ frame: round(row.frame), value: round(value) });
  function peak(a: number, b: number, read: (r: Frame, i: number) => number, sign = 1) {
    let i = Math.round(a * sub),
      best = read(rows[i], i),
      index = i;
    for (++i; i <= Math.round(b * sub); ++i) {
      const next = read(rows[i], i);
      if (sign * (next - best) > 0) {
        index = i;
        best = next;
      }
    }
    return sample(rows[index], best);
  }
  const shiftMm = peak(
    event.from,
    land,
    (r) => 1000 * r.pelvis.clone().sub(begin.pelvis).dot(across),
  );
  const dropMm = sample(strike, 1000 * (begin.pelvis.y - strike.pelvis.y));
  const heelAtLiftMm = sample(off, 1000 * (off[side].heel.y - begin[side].heel.y));
  const backPitchDeg = sample(strike, strike[support].pitch);
  const angle = (r: Frame) => r[support].knee;
  const high = peak(lift, land, angle),
    low = peak(lift, land, angle, -1);
  const stanceExcursionDeg = {
    frame: Math.max(high.frame, low.frame),
    value: round(high.value - low.value),
  };
  const hz = sub * fps;
  // Use a centred stencil in physical time. Constant ground velocity
  // cancels in second differences. Do not use a derivative across a loop.
  const stride = Math.max(
    1,
    Math.min(Math.round(hz / 60), lift * sub, rows.length - 1 - land * sub),
  );
  const ankle = (i: number) => rows[i][side].anklePoint.dot(forward);
  const forwardAccel = (_: Frame, i: number) =>
    (ankle(i - stride) - 2 * ankle(i) + ankle(i + stride)) * (hz / stride) ** 2;
  const pickupMps2 = peak(lift, lift + 0.7 * (land - lift), forwardAccel);
  // A gentler pickup can move a hitch to the other end of the swing.
  // Report the signed minimum separately, through the first heel-down.
  const brakingMps2 = peak((lift + land) / 2, land, forwardAccel, -1);
  // A knee can pass every joint check and still snap straight, then
  // fold again before the heel takes weight. Locate the reversal on
  // the evaluated chain, including the subframes of a reopened take.
  const straightest = peak((lift + land) / 2, land, (r) => r[side].knee, -1);
  const extended = at(straightest.frame)[side];
  const extension = {
    joint: 'calf_' + side,
    side,
    frame: straightest.frame,
    kneeDeg: straightest.value,
    atLandingDeg: round(strike[side].knee),
    spareReachMm: round(1000 * (extended.leg - extended.hip.distanceTo(extended.anklePoint))),
  };
  const kneeReboundDeg = sample(at(straightest.frame), strike[side].knee - extended.knee);
  const peakKneeRateDegPerSec = peak(
    lift,
    land,
    (_, i) =>
      (Math.abs(rows[i + stride][side].knee - rows[i - stride][side].knee) * hz) / (2 * stride),
  );
  const wrist = (s: Side) => {
    const relative = (r: Frame) =>
      r[s].wrist
        .clone()
        .addScaledVector(ground, -r.frame / fps)
        .sub(r.pelvis)
        .dot(forward);
    return round(1000 * (relative(strike) - relative(begin)));
  };
  // A large drop can still look unweighted when it finishes before
  // contact. Time its low point across the whole first exchange.
  const lowPoint = peak(lift, event.otherLift, (r) => 1000 * (begin.pelvis.y - r.pelvis.y));
  const lowPointMs = {
    frame: lowPoint.frame,
    value: round((1000 * (lowPoint.frame - land)) / fps),
  };
  const verticalSpeedMps = round(
    ((rows[land * sub + stride].pelvis.y - rows[land * sub - stride].pelvis.y) * hz) / (2 * stride),
  );
  const turn = (region: 'pelvis' | 'shoulders') => {
    const axis = (r: Frame) => new Vector3(1, 0, 0).applyQuaternion(r.trunk[region]);
    const a = axis(begin),
      b = axis(strike),
      sign = side === 'l' ? 1 : -1;
    const yaw = MathUtils.radToDeg(Math.atan2(b.z, b.x) - Math.atan2(a.z, a.x));
    const down = (v: Vector3) => MathUtils.radToDeg(Math.atan2(-v.y, Math.hypot(v.x, v.z)));
    return {
      leadForwardDeg: round(sign * (MathUtils.euclideanModulo(yaw + 180, 360) - 180)),
      leadDownDeg: round(sign * (down(b) - down(a))),
    };
  };
  const bend = (s: Side) => ({
    atLift: round(off[s].elbowBend),
    atLanding: round(strike[s].elbowBend),
    atNextLanding: round(at(event.otherLand)[s].elbowBend),
  });
  const acceptance = {
    lowPoint,
    verticalSpeedMps,
    pelvis: turn('pelvis'),
    shoulders: turn('shoulders'),
    elbowBendDeg: { l: bend('l'), r: bend('r') },
  };
  const measures = {
    shiftMm,
    dropMm,
    lowPointMs,
    heelAtLiftMm,
    backPitchDeg,
    stanceExcursionDeg,
    pickupMps2,
    kneeReboundDeg,
  };
  const advance = strike[side].heel.clone().sub(begin[side].heel).dot(forward);
  // A later press has no bearing on the first step. Check the time of
  // loads and obstacles, and take the shortest turn across angular wrap.
  const opening = rows.slice(event.from * sub, event.otherLand * sub + 1);
  const active = (q: { from: number; to: number }) =>
    q.from <= event.otherLand && q.to >= event.from;
  const loaded =
    cfg.payloads.length > 0 ||
    cfg.loads.some(active) ||
    cfg.contacts?.some((c) => c.effector.startsWith('hand_') && active(c));
  const turning = opening.some(
    (r) => Math.abs(MathUtils.euclideanModulo(r.rootYaw - begin.rootYaw + 180, 360) - 180) > 5,
  );
  const crossing = opening.some((r) => r.l.obstacles?.length || r.r.obstacles?.length);
  const within =
    advance > 0.3 && advance < 0.95 && (land - lift) / fps > 0.24 && (land - lift) / fps < 0.75;
  const referenceExcluded = loaded
    ? 'loaded'
    : turning
      ? 'turning'
      : crossing
        ? 'crossing'
        : !within
          ? 'distanceOrTime'
          : undefined;
  const comparable = referenceExcluded === undefined;
  const review = comparable
    ? prompts.flatMap(([cue, metric, reference, joint, unit, direction]) => {
        const { value, frame } = measures[metric];
        if (direction === 'below' ? value >= reference : value <= reference) return [];
        const limb = metric === 'backPitchDeg' || metric === 'stanceExcursionDeg' ? support : side;
        return [
          {
            cue,
            metric,
            joint: joint === 'pelvis' ? joint : joint + '_' + limb,
            side: joint === 'pelvis' ? 'center' : limb,
            frame,
            measured: value,
            reference,
            direction,
            unit,
          },
        ];
      })
    : [];
  return {
    ...event,
    support,
    ...measures,
    brakingMps2,
    extension,
    acceptance,
    peakKneeRateDegPerSec,
    kneePeakDeg: peak(lift, land, (r) => r[side].knee),
    leadPitchDeg: round(off[side].pitch),
    wristAtLandingMm: { l: wrist('l'), r: wrist('r') },
    forwardMm: round(1000 * advance),
    comparable,
    ...(referenceExcluded ? { referenceExcluded } : {}),
    review,
  };
}

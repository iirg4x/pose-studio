import { MathUtils, Quaternion, Vector3 } from 'three';
import { contactRoll, rollPhase } from './footRoll';
import { checkCarry } from './carry';
import { crossingMarks, raiseSwing } from './crossing';
import { restTiming } from './walkRest';
import { fitPath, profile } from './gaitFit';
import { firstFlight, firstRoll, followRoll, trailingHeel } from './gaitInitiation';
import { sample, type ControlId, type Pose } from '../core/model';
import { keySamples } from './angularBalance';
import { flat, footprint, shoePose, type SoleGoal } from './bodyAuthoring';
import { orientation, type Shoes } from './contactGeometry';
import type { WalkOptions, Step } from './footsteps';
import { range, sides, type Contact, type Side } from './physicalModel';
import type { PoseSampler, Clip } from './poseSampler';
import { arc, smooth } from './worldTracks';
import { leftOf, tangent, walkCurve } from './walkCurve';
import { StepCountError, makeRhythm, overgroundRanges } from './walkRhythm';
export { overgroundRanges } from './walkRhythm';

const { lerp, clamp } = MathUtils;
const ease = (x: number) => smooth(clamp(x, 0, 1));
const direction = (s: Side) => (s === 'l' ? 1 : -1);

export interface Passage extends Step {
  origin: Vector3;
  fromM: number;
  toM: number;
  touch: number;
  finish: number;
  scale: number;
  start: boolean;
  end: boolean;
}

export function footfalls(op: WalkOptions, fps: number, end: number, floor: number, substeps = 4) {
  if (op.cycle !== undefined && typeof op.cycle !== 'boolean')
    throw Error('cycle must be boolean.');
  const cycle = op.cycle === true;
  const timing = restTiming(op.rest, cycle, fps, end);
  if (op.carry !== undefined) checkCarry(op.carry);
  if (
    !Number.isInteger(op.steps) ||
    typeof op.steps !== 'number' ||
    op.steps < (cycle ? 2 : 3) ||
    op.steps > 80 ||
    op.distance === undefined ||
    !sides.includes(op.lead ?? 'l')
  )
    throw Error(
      'For an overground walk supply a forward distance and a step count (at least three for a start and stop). Use timed steps for custom marks.',
    );
  if (op.stiffnessNpm !== undefined || op.dampingNsPm !== undefined)
    throw Error('Choose spring for an adjustable stance spring.');
  if (
    cycle &&
    (op.steps % 2 !== 0 ||
      (op.rhythm === undefined && op.carry === undefined && end % (op.steps / 2) !== 0))
  )
    throw Error(
      'For a cycle use an even step count and an integer number of frames per full stride.',
    );
  // Give both sides a full warm-up and run-out. Trim to a double-support
  // seam after the ankle, torso and elbow responses have settled.
  const count = op.steps + (cycle ? 8 : 0),
    lead = op.lead ?? 'l';
  const other = lead === 'l' ? 'r' : 'l';
  const width = range(op.stanceWidth ?? 0.152, 'stanceWidth', ...overgroundRanges.stanceWidthM);
  const travel = range(op.distance, 'distance', 0.2, 64);
  const nominal = travel / (cycle ? op.steps : count - 1.4);
  const rest = timing
    ? ({
        ...timing,
        startOn: other,
        finishOn: timing.finishOn ?? (count % 2 ? lead : other),
      } as const)
    : undefined;
  const frames = rest?.walkFrames ?? end;
  const duration = frames / (cycle ? op.steps : count + 1.72);
  if (
    nominal < overgroundRanges.stepLengthM[0] ||
    nominal > overgroundRanges.stepLengthM[1] ||
    duration / fps < overgroundRanges.stepSeconds[0] ||
    duration / fps > overgroundRanges.stepSeconds[1] ||
    fps < overgroundRanges.minimumFps
  )
    throw new StepCountError(
      'Use 20 fps or higher and walking distances and durations. See the overground example for step length and timing.',
    );
  const clearance = range(op.clearance ?? 0.022, 'clearance', ...overgroundRanges.clearanceM);
  if (cycle && op.turn !== undefined)
    throw Error('Use a start-to-stop take for a turn. A translated loop needs a common heading.');
  const curve = op.turn === undefined ? undefined : walkCurve(op.turn, travel, nominal);
  if (op.stepOver !== undefined && (cycle || curve))
    throw Error('Step over a beam on a straight, finite walk.');
  const rhythm =
    op.rhythm === undefined && !curve && !op.carry && !rest && op.stepOver === undefined
      ? undefined
      : makeRhythm(op.rhythm === undefined ? {} : op.rhythm, {
          cycle,
          steps: op.steps,
          lead,
          fps,
          hz: fps * substeps,
          frames,
          duration,
          distance: travel,
          nominal,
          width,
          fitWidth: op.stanceWidth === undefined && !curve && !op.carry && !op.stepOver,
          clearance,
        });
  const initiation = rhythm?.startFromRest ?? 0;
  if (initiation && (cycle || curve || op.carry || op.stepOver))
    throw Error(
      'Use startFromRest on a straight, unloaded, ground-level walk with a beginning and end.',
    );
  const crossing =
    op.stepOver === undefined
      ? undefined
      : crossingMarks(op.stepOver, rhythm!, lead, fps, floor, travel);
  if (rhythm && rest) {
    for (const beat of rhythm.padded) beat.land += rest.beforeFrames;
    rhythm.end = end;
  }
  if (rhythm) end = rhythm.end;
  else if (cycle) end = Math.round(duration * (count + 1.72));
  let z = rhythm?.originZ ?? 0.072 - (cycle ? 3.35 * nominal : 0);
  const standingWidth = rest && op.stanceWidth === undefined ? width + 0.034 : width;
  const baseWidth = op.stanceWidth ?? lerp(standingWidth, 0.214, initiation);
  const marks = {
    l: footprint('l', floor, baseWidth / 2, z),
    r: footprint('r', floor, baseWidth / 2, z),
  };
  if (rest) {
    const offset = lerp(0.25, 0.08, initiation) * rest.staggerM;
    marks[lead].z -= offset;
    marks[other].z += offset;
  }
  // Point the relaxed foot farther out. Change heading only in the
  // swing, never by twisting a planted shoe about its sole.
  const heading = { l: 0, r: 0 };
  if (rest) {
    heading[lead] = direction(lead) * lerp(9, 3, initiation);
    heading[other] = direction(other) * lerp(5, 3, initiation);
  }
  const feet = Array.from({ length: end + 1 }, () => ({
    l: { ...flat(marks.l), yaw: heading.l },
    r: { ...flat(marks.r), yaw: heading.r },
  }));
  const contacts: Contact[] = [];
  const steps: Passage[] = [];
  // Shorten the first and penultimate advances to start and brake.
  // The final swing closes beside the loaded foot. The middle steps
  // cover two alternating footprints for each swing.
  const start = { l: 0, r: 0 };
  const stations = { l: z - 0.072, r: z - 0.072 };
  const add = (s: Side, to: number) =>
    contacts.push({
      effector: s === 'l' ? 'foot_l' : 'foot_r',
      from: start[s],
      to,
      patch: 'roll',
      target: marks[s].toArray(),
      yawDeg: heading[s],
    });
  const brisk = (rhythm?.transfer ?? 0) * ease(((nominal * fps) / duration - 1.52) / 0.26);
  for (let i = 0; i < count; i++) {
    const side = i % 2 ? other : lead;
    const beat = rhythm?.padded[i];
    const land = beat?.land ?? Math.round((i + (i === 0 ? 1.595 : 1.67)) * duration);
    const lift =
      i === 0
        ? (rest?.beforeFrames ?? 0) + Math.round(0.825 * duration)
        : steps[i - 1].land +
          Math.max(
            2,
            Math.round(
              (i === count - 1
                ? 0.26 - 0.045 * brisk
                : i === 1
                  ? lerp(0.25, 0.31, initiation) - 0.059 * brisk
                  : 0.2 - 0.036 * brisk) * (beat?.span ?? duration),
            ),
          );
    if (beat) z += beat.length;
    else if (i < count - 1) z += nominal * (i === 0 ? 0.85 : i === count - 2 ? 0.75 : 1);
    const fromM = stations[side],
      toM = z - 0.072;
    const closed = rest && i >= count - 2;
    const mark = footprint(side, floor, (closed ? standingWidth : (beat?.width ?? width)) / 2, z);
    const to = curve ? curve.mark(toM, mark.x, floor) : mark,
      origin = marks[side];
    const yaw = curve?.angle(toM) ?? 0;
    if (closed)
      to.addScaledVector(
        tangent(curve?.angle(toM) ?? 0),
        (side === rest.finishOn ? 0.5 : -0.5) * rest.staggerM,
      );
    const step: Passage = {
      side,
      lift,
      land,
      origin,
      fromM,
      toM,
      ...(curve || closed
        ? { yawDeg: yaw + (closed ? direction(side) * (side === rest.finishOn ? 5 : 11) : 0) }
        : {}),
      to: to.toArray(),
      clearance: beat?.clearance ?? clearance,
      touch: start[side],
      finish: end,
      scale: clamp((curve ? toM - fromM : to.z - origin.z) / 1.38, 0.35, 1.08),
      start: i === 0,
      end: i === count - 1,
    };
    // A more articulated toe needs less extra lift to clear the floor.
    // Keep an explicitly authored clearance intact and report the exact
    // controller input to the planner.
    if (step.start && initiation && op.clearance === undefined)
      step.clearance! *= lerp(1, 0.61, initiation);
    if (rhythm?.response && op.clearance === undefined && i > 2 && !step.end)
      step.clearance! *= 1 - 0.37 * rhythm.response * clamp(0.26 + step.scale * 0.74, 0.62, 1);
    if (i > 1) steps[i - 2].finish = lift;
    steps.push(step);
    add(side, lift);
    start[side] = land;
    marks[side] = to;
    heading[side] = step.yawDeg ?? 0;
    stations[side] = toM;
    for (let f = land; f <= end; f++) feet[f][side] = { ...flat(to), yaw: step.yawDeg ?? 0 };
  }
  for (const s of sides) add(s, end);
  for (const pair of feet)
    for (const s of sides) {
      pair[s].roll = true;
      pair[s].toePitch = 0;
    }
  // Start inside double support, away from the rapid toe release.
  // At a brisk pace rounding the usual phase can land on lift itself.
  const offset = cycle
    ? steps[3].land +
      (rhythm?.transfer
        ? Math.floor((steps[4].lift - steps[3].land) / 2)
        : Math.max(1, Math.round(0.117 * (rhythm?.padded[4].span ?? duration))))
    : 0;
  return {
    feet,
    contacts,
    steps,
    width,
    travel,
    nominal,
    duration,
    lead,
    fps,
    offset,
    cycle,
    rhythm,
    curve,
    rest,
    crossing,
  };
}

export type Route = ReturnType<typeof footfalls>;

export function visibleSteps(route: Route, end: number) {
  const { offset } = route;
  return route.steps
    .filter((q) => q.lift >= offset && q.land <= offset + end)
    .map(({ side, lift, land, to, clearance, yawDeg }) => ({
      side,
      ...(yawDeg === undefined ? {} : { yawDeg }),
      lift: lift - offset,
      land: land - offset,
      to,
      clearance,
    }));
}

// Timings and shape informed by Horst et al., overground trials (2019).
// See docs/MECHANICS.md. Angles here are for the two-link Manny shoe,
// whose ankle, heel and metatarsal have different offsets from the markers.
export function rollFeet(sampler: PoseSampler, shoes: Shoes, route: Route, sub: number) {
  const steps = route.steps.map((r) => ({ ...r, land: r.land * sub, lift: r.lift * sub }));
  const nominalDuration = route.duration * sub;
  const roll = route.rhythm?.roll;
  const placement = route.rhythm?.footPlacement ?? 0;
  const rolling = placement * (route.rhythm?.footRoll ?? 0);
  const coarse = roll?.coarse ?? 0;
  const initiation = route.rhythm?.startFromRest ?? 0;
  const feet = Array.from({ length: (route.feet.length - 1) * sub + 1 }, (_, k) => {
    const { l, r } = route.feet[Math.floor(k / sub)];
    return { l: { ...l }, r: { ...r } };
  });
  const shoe = (s: Side, goal: SoleGoal) => shoePose(sampler.rig, shoes, s, goal).ankle;
  for (const [i, step] of steps.entries()) {
    const { side: s, land, lift } = step;
    const duration = route.rhythm && i > 0 ? land - steps[i - 1].land : nominalDuration;
    const power = step.start
      ? lerp(0.12, 0.39, initiation)
      : step.end
        ? 0.49
        : clamp(0.26 + step.scale * 0.74, 0.62, 1);
    const strikeGoal = step.end ? 4.8 : step.start ? 12 : clamp(16 + 6.5 * step.scale, 12, 22.5);
    const baseStrike = i < 2 ? lerp(strikeGoal, i === 0 ? 16 : 20, initiation) : strikeGoal;
    // The initial and closing steps have their own support mechanics.
    const recovery = i > 2 && !step.end ? rolling : 0;
    const fit = i > 2 && !step.end ? (route.rhythm?.response ?? 0) * power : 0;
    const adjust = i > 2 && !step.end ? power * (roll?.amount ?? 0) : 0;
    const strike = baseStrike + adjust * (roll?.strike ?? 0);
    const follow = i === 1 || (i === 2 && !step.end) ? initiation : 0;
    const leave =
      power *
        (i === 1 ? lerp(49, 62, follow) : i === 2 ? lerp(44, 61, follow) : 40 + 11 * recovery) +
      1.5 * fit +
      adjust * (roll ? roll.leave + roll.release : 0);
    const peelShare =
      i === 1 ? lerp(0.53, 0.34, follow) : lerp(0.36, 0.43, follow) - (roll?.peel ?? 0.23) * adjust;
    const release =
      i === 0
        ? lift - duration * lerp(0.29, 0.368, initiation)
        : i === 1
          ? steps[i - 1].land - duration * lerp(0.4, 0.34, initiation)
          : steps[i - 1].land -
            duration * (fit && roll?.follow ? lerp(0.32, roll.releaseStart, power) : 0.32);
    const settle = route.rhythm
      ? (0.26 + (recovery ? 0.044 * coarse : 0)) *
        (steps[i + 1] ? steps[i + 1].land - land : duration)
      : duration * 0.194;
    const flatten = Math.min(feet.length - 1, land + Math.max(2 * sub, Math.round(settle)));
    for (let f = Math.ceil(release); f <= lift; f++) {
      const phase = (f - release) / (lift - release);
      const pitch =
        leave *
        profile(
          i === 1
            ? [0, 0.062, 0.26, 0.447, 0.616, 0.798, 1]
            : i === 2
              ? [0, 0.029, 0.122, 0.302, 0.52, 0.74, 1]
              : [0, 0.02, 0.094, 0.225, 0.428, 0.681, 1],
          phase,
        );
      const row = feet[f][s];
      row.pitch = follow
        ? lerp(pitch, leave * trailingHeel(i === 1, f, release, steps[i - 1].land, lift), follow)
        : pitch;
      if (fit) {
        // Keep the heel lower until the opposite foot takes weight.
        // Catch up smoothly before the toes release.
        const peak = (steps[i - 1].land - release) / (lift - release);
        const u = phase <= peak ? phase / peak : (1 - phase) / (1 - peak);
        row.pitch = Math.max(0, pitch - (5.8 * fit - adjust * (roll?.rise ?? 0)) * ease(u));
      }
      // Keep the forefoot planted as the heel lifts. Peel the toes only
      // after the other heel lands and weight starts leaving this foot.
      const peel = clamp(
        (f - (steps[i - 1]?.land ?? lift)) / (lift - (steps[i - 1]?.land ?? lift - 1)),
        0,
        1,
      );
      if (route.rhythm && i > 1 && !step.end)
        row.pitch += (1.5 - (roll?.follow ?? 0) * 2) * power * arc(peel);
      if (recovery) {
        const clock = rollPhase(f, release, steps[i - 1].land, lift);
        const angle = leave * profile([0, 0.017, 0.046, 0.1, 0.216, 0.347, 0.515, 0.73, 1], clock);
        row.pitch = lerp(row.pitch, angle, (0.73 - 0.28 * coarse) * recovery);
      }
      row.toePitch = -row.pitch * (1 - peelShare * peel * peel);
    }
    for (let f = land; f <= flatten; f++) {
      const phase = (f - land) / (flatten - land);
      feet[f][s].pitch =
        -strike *
        (route.rhythm
          ? (1 - phase) ** 2 *
            (1 + 0.05 * phase + 2.35 * phase * phase) *
            (1 - (0.34 * fit + adjust * (roll?.settle ?? 0)) * (1 - (1 - phase) ** 2.5))
          : (1 - phase) ** 2.28);
      // Let the ankle keep travelling around the planted heel on the
      // first step. Reusing a cruising roll can brake it twice as the
      // knee starts to accept weight.
      if (step.start && initiation)
        feet[f][s].pitch = lerp(feet[f][s].pitch, -strike * (1 - phase) ** 2.7, initiation);
    }
    const a = shoe(s, feet[lift][s]),
      b = shoe(s, feet[land][s]);
    const level = shoe(s, flat(step.origin)).y;
    const top = level + 0.139 * power;
    const splay = direction(s) * Math.min(0.023, 0.022 * step.scale);
    for (let f = lift + 1; f < land; f++) {
      const phase = (f - lift) / (land - lift);
      const crossing = route.crossing;
      const leading = crossing?.index === i;
      const trailing = crossing && crossing.index + 1 === i;
      const envelope = 64 * phase ** 3 * (1 - phase) ** 3;
      const advance = (phase ** 3 * (1 - phase) ** 2) / (0.6 ** 3 * 0.4 ** 2);
      const u = phase + (leading ? 0.167 * advance : trailing ? -0.079 * envelope : 0);
      const g = feet[f][s];
      if (route.curve || route.rest) g.yaw = lerp(feet[lift][s].yaw, feet[land][s].yaw, ease(u));
      const pitch = profile([leave / power, 53, 57, 55, 46, 36, 24, 12, 1, -9, -18, -21.4, -19], u);
      g.pitch = pitch >= 0 ? pitch * power : (pitch * strike) / 19;
      if (route.rhythm && u > 0.7) g.pitch += 2.5 * power * arc((u - 0.7) / 0.3);
      g.toePitch =
        -leave *
        (i === 1
          ? 0.47 * (1 - u) ** 2.4
          : (step.start ? 1 : 1 - peelShare) * (1 - ease((u - 0.04) / 0.78)));
      if (fit) {
        // The shank recovers under the body while the toes still trail.
        // Measure the bottom of this articulated shape before fitting lift.
        g.pitch += fit * profile([0, 3.3, 5.3, 5.5, 5, 3.9, 2.5, 0.9, 0, 0, 0, 0, 0], u);
        g.toePitch -= fit * profile([0, 5.5, 10.5, 11, 8.9, 7, 3.1, 0.4, 0, 0, 0, 0, 0], u);
      }
      if (adjust) {
        // Continue from the actual toe hinge at release. Keep the
        // forefoot trailing while the knee carries the ankle forward.
        g.pitch +=
          adjust *
          profile([roll!.leave, 2.57, 3.1, 3.1, 2.79, 2.17, 1.55, 0.81, 0.37, 0, 0, 0, 0], u);
        g.toePitch -=
          adjust * profile([0, 0.62, 1.55, 1.86, 1.55, 1.02, 0.47, 0, 0, 0, 0, 0, 0], u);
        if (u > 0.54)
          g.pitch +=
            adjust * profile([0, 1.08, 2.19, 3, 2.55, 2.07, 0.96, 0, 0, 0], (u - 0.54) / 0.46);
      }
      if (leading) g.pitch = lerp(g.pitch, -3, 0.88 * advance);
      if (trailing) g.pitch += envelope * 7;
      if (placement) {
        // Use the shoe's own long axis for banking. Keep the knee
        // plane and translation aligned with the route. Leave the
        // planted heel and toe orientations free of swing correction.
        const lateral = direction(s) * placement * power;
        const gate = ease(u / 0.19) * ease((1 - u) / 0.19);
        g.swingYaw = lateral * gate * profile([5, 7, 8, 9, 10, 11, 10, 5, 0], u);
        g.bank = lateral * gate * profile([0, 4, 8, 7, 4, 0, -3, -5, -6], u);
      }
      if (step.start && initiation) firstRoll(g, u, initiation, leave);
      if (follow) followRoll(g, u, follow, leave, strike, peelShare, i === 1);
      if (recovery)
        g.pitch += recovery * power * profile([0, 12, 13, 11, 9, 6, 4, 3, 3, 3, 2, 0, 0], u);
      const min = shoe(s, g).y;
      const z = profile(
        [0, i === 1 ? 0.06 : 0.078, i === 1 ? 0.174 : 0.192, 0.32, 0.46, 0.625, 0.812, 0.952, 1],
        u,
      );
      const ankle = a.clone().lerp(b, z);
      if (adjust)
        ankle.addScaledVector(
          tangent(g.yaw),
          adjust * roll!.recovery * profile([0, 0.52, 0.98, 1, 0.63, 0.2, 0, 0, 0], u),
        );
      if (route.curve) {
        const { center } = route.curve;
        const chord = center(step.fromM).lerp(center(step.toM), z);
        // Bring the swinging shoe around the planted leg along the arc.
        // A straight chord cuts across the inside foot on a tight bend.
        ankle.add(center(lerp(step.fromM, step.toM, z)).sub(chord));
      }
      if (route.rhythm && u > 0.66 && !step.start && !step.end) {
        // Decelerate the shank before the heel takes load. Taper both
        // position and velocity corrections to zero at contact.
        const t = (u - 0.66) / 0.34;
        ankle.addScaledVector(tangent(g.yaw), -0.02 * power * 64 * t ** 3 * (1 - t) ** 3);
      }
      ankle.addScaledVector(leftOf(g.yaw), splay * arc(clamp(u * 1.41, 0, 1)));
      const desire = profile(
        [
          a.y,
          lerp(a.y, top, 0.61),
          top,
          lerp(top, level, 0.12),
          lerp(top, level, 0.41),
          lerp(top, level, 0.73),
          level + 0.021,
          level + 0.023,
          b.y,
        ],
        u,
      );
      const cushion =
        step.clearance! * profile([0, 0.72, 1.04, 0.99, 0.85, 0.64, 0.39, 0.26, 0], u);
      const low = min + cushion;
      ankle.y = 0.5 * (desire + low + Math.hypot(desire - low, 0.009 * arc(u)));
      if (route.rhythm?.transfer && u > 0.72 && !step.start && !step.end) {
        const t = (u - 0.72) / 0.28;
        const lead = route.rhythm.transfer * power * 5 * t ** 3 * (1 - t);
        ankle.y += 0.009 * lead;
        ankle.addScaledVector(tangent(g.yaw), -0.01 * lead);
      }
      if (fit && u > 0.6) {
        // Complete the swing earlier and decelerate into the heel roll.
        const advance = profile([0, 11.3, 30.2, 43.4, 45, 40.2, 21.1, 4.5, 0], (u - 0.6) / 0.4);
        ankle.addScaledVector(tangent(g.yaw), 0.001 * fit * advance);
        if (adjust)
          ankle.addScaledVector(
            tangent(g.yaw),
            -0.01 * adjust * profile([0, 0.18, 0.38, 0.45, 0.64, 1, 1, 0.6, 0], (u - 0.6) / 0.4),
          );
      }
      if (adjust && roll?.follow) {
        // Blend the extra reach at release back out before the opposite
        // heel strike. Keep the cushion and the final shoe fit active.
        const rise = profile([0, 0.65, 1, 0.87, 0.6, 0.4, 0.22, 0.07, 0, 0, 0], u);
        const settle =
          u > 0.56
            ? profile([0, -0.4, -0.73, -1, -1, -0.6, 0.28, 0.97, 0.85, 0], (u - 0.56) / 0.44)
            : 0;
        const amount = roll.follow * power * 0.001;
        ankle.y += amount * (lerp(3, 2, roll.reach) * rise + lerp(2, 3, roll.reach) * settle);
        if (u > 0.56)
          ankle.addScaledVector(
            tangent(g.yaw),
            -2 *
              amount *
              (1 - roll.reach) *
              profile([0, 0.18, 0.38, 0.45, 0.64, 1, 1, 0.6, 0], (u - 0.56) / 0.44),
          );
      }
      if (placement)
        ankle.addScaledVector(
          leftOf(g.yaw),
          direction(s) * placement * power * 0.001 * profile([0, 3, -1, -4, -2, 6, 15, 13, 0], u),
        );
      if (step.start && initiation)
        firstFlight(ankle, a, b, level, min, step.clearance!, u, initiation);
      if (i === 1 && initiation)
        ankle.z += initiation * 0.001 * profile([0, 0, 1, 1, 2, 4, 7, 8, 9, 5, 0], u);
      g.swingAnkle = ankle;
    }
  }
  const hz = route.fps * sub;
  // Match the contact tangents. Blending only the horizontal swing is
  // insufficient at touchdown, where the pitch reverses and the ankle
  // rolls forwards around a heel fixed in world space.
  for (const side of sides) {
    const targets = feet.map((q) => q[side]);
    const curves = targets.map((r) => [r.pitch, r.toePitch!]);
    for (const [index, step] of steps.entries()) {
      if (step.side !== side) continue;
      for (const t of [step.lift, step.land]) {
        const reach = Math.max(1, Math.round((t === step.land ? 0.032 : 0.047) * hz));
        for (let f = t - reach + 1; f < t + reach; f++) {
          const radius = reach - Math.abs(f - t);
          const v = [0, 0];
          let sum = 0;
          for (let j = -radius; j <= radius; j++) {
            const weight = 1 + Math.cos((Math.PI * j) / (radius + 1));
            sum += weight;
            for (let k = 0; k < 2; k++) v[k] += weight * curves[f + j][k];
          }
          targets[f].pitch = v[0] / sum;
          targets[f].toePitch = v[1] / sum;
        }
        if (initiation && step.start && t === step.land)
          contactRoll(targets, curves, t, hz, true, initiation);
        if (initiation && t === step.lift && (index === 1 || (index === 2 && !step.end)))
          contactRoll(targets, curves, t, hz, false, initiation, 0.04);
        if (roll && (roll.amount || rolling) && !step.end && index > 2)
          contactRoll(
            targets,
            curves,
            t,
            hz,
            t === step.land,
            lerp(roll.amount, 1, rolling),
            lerp(roll.releaseSeconds, 0.036 + 0.025 * coarse, rolling),
            lerp(0.065, 0.27, rolling),
            0.016 + 0.034 * coarse,
          );
      }
    }
    const planted = targets.map((q) => !q.swingAnkle);
    const base = targets.map((q) => shoe(side, { ...q, swingAnkle: undefined }));
    const points = targets.map((q, i) => q.swingAnkle ?? base[i]);
    for (const axis of ['x', 'y', 'z'] as const) {
      const sign = axis === 'y' ? -1 : 1;
      const bound = base.map((b, i) => (axis === 'y' && !planted[i] ? -b.y - 0.001 : Infinity));
      const solved = fitPath(
        points.map((p) => sign * p[axis]),
        bound,
        hz,
        axis === 'z'
          ? (roll?.horizontalSeconds ?? 0.031)
          : axis === 'y'
            ? (roll?.verticalSeconds ?? 0.026)
            : 0.026,
        planted,
        // Match the release velocity to the planted foot over time.
        // At high sample rates a position fit alone leaves a one-sample
        // acceleration spike as the heel touches the floor.
        route.curve ? 0.023 : (roll?.jerkSeconds ?? 0.016) * (route.rhythm?.response ?? 0),
      );
      targets.forEach((q, i) => {
        if (q.swingAnkle) q.swingAnkle[axis] = sign * solved[i];
      });
    }
    raiseSwing(sampler, shoes, route, sub, side, targets);
  }
  route.feet = feet.filter((_, i) => i % sub === 0);
  // Fit the material pivot at subframes, too. Independent interpolation
  // of the ankle position and foot rotation otherwise drifts at contact.
  return (clip: Clip) => {
    const p = clip.project;
    const first = route.offset * sub;
    const active = feet.slice(first, first + p.end * sub + 1);
    keyFeet(sampler, clip, shoes, active, sub);
    return active;
  };
}

export function keyFeet(
  sampler: PoseSampler,
  clip: Clip,
  shoes: Shoes,
  active: Record<Side, SoleGoal>[],
  sub: number,
) {
  const p = clip.project;
  const edits: { id: ControlId; f: number; pose: Pose }[] = [];
  for (const side of sides) {
    const foot = side === 'l' ? 'foot_l' : 'foot_r',
      toe = side === 'l' ? 'toe_l' : 'toe_r';
    const bind = orientation(sampler.rig.rest.get('ball_' + side)!.world);
    for (const [i, pair] of active.entries()) {
      const f = i / sub;
      const { ankle, q, hinge } = shoePose(sampler.rig, shoes, side, pair[side]);
      const local = bind.clone().invert().multiply(hinge).multiply(bind).normalize();
      const root = sample(p.tracks.root, f);
      const localRoot = new Quaternion(...root.q).invert();
      const offset = ankle.sub(new Vector3(...root.p)).applyQuaternion(localRoot);
      q.premultiply(localRoot);
      edits.push({
        id: foot,
        f,
        pose: { ...sample(p.tracks[foot], f), p: offset.toArray(), q: q.toArray() },
      });
      edits.push({ id: toe, f, pose: { ...sample(p.tracks[toe], f), q: local.toArray() } });
    }
  }
  keySamples(clip, edits, sub);
}

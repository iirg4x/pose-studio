import { MathUtils, Vector3 } from 'three';
import { blockBody, initializeBody, setContacts, type Staging } from './bodyAuthoring';
import { pressurePath } from './centroidal';
import { round, xyz } from './contactGeometry';
import type { WalkOptions } from './footsteps';
import { massTargets } from './massTargets';
import { joiningSwing, openingRotation } from './gaitInitiation';
import { groundPath } from './walkingPressure';
import { footfalls, rollFeet, visibleSteps, type Route } from './overgroundFeet';
import { physicalSettings, sides } from './physicalModel';
import { periodicSupport } from './periodicSupport';
import { jointResponse } from './physics';
import type { Clip, PoseSampler } from './poseSampler';
import { smoothBodyTracks } from './spline';
import { solveSupport } from './strideBalance';
import { strikeBalance } from './strikeBalance';
import { settleHeel } from './settleHeel';
import { walkingHeight } from './walkingHeight';
import { smooth } from './worldTracks';
import { orientWalk } from './walkCurve';
import { stepClock } from './walkRhythm';
import { fitWristPath } from './wristPath';
import { trunkFollow, type TrunkPhase } from './trunkFollow';
import { standingPosture } from './walkRest';
import { crossingPosture } from './crossing';
import { attachBeam } from './sceneProps';
import { attachCase } from './caseAsset';
import { carryLoad, fitGrip, stageCarry } from './carry';

const { lerp, clamp } = MathUtils;
const ramp = (t: number) => smooth(clamp(t, 0, 1));

// Periodic cubic through phase landmarks. A stride here runs from one
// heel strike to the next strike of the SAME foot. The pelvis turns into
// heel strike, the shoulders go the other way, and peak elbow flexion is
// closer to the opposite strike. See the overground validation notes.
function cycle(values: number[], t: number) {
  const n = values.length,
    x = (((t % 1) + 1) % 1) * n,
    i = Math.floor(x),
    u = x - i;
  const a = values[(i + n - 1) % n],
    b = values[i % n],
    c = values[(i + 1) % n],
    d = values[(i + 2) % n];
  return lerp(b, c, u * u * (3 - 2 * u)) + (u * (1 - u) * ((1 - u) * (c - a) - u * (d - b))) / 2;
}

function posture(route: Route, x: number[], z: number[], floor: number, fps: number) {
  const { feet, steps, duration, lead, nominal } = route;
  const end = feet.length - 1;
  const first = steps[0],
    last = steps.at(-1)!,
    braking = steps.at(-2)!;
  const radius = clamp(nominal / 0.71, 0.55, 1.12);
  const before = route.rest?.beforeFrames ?? 0;
  const follow: TrunkPhase[] = [];
  const rows: Staging[] = feet.map((targets, i) => {
    const u = ramp(i / end);
    const clock = route.rhythm ? stepClock(route.rhythm, i) : undefined;
    const effort = clock?.effort ?? 1;
    const action = clamp(1 + 0.6 * (effort - 1), 0.81, 1.21);
    const root = new Vector3(0, floor, z[i] - z[0] + u * (route.travel - z[end] + z[0]));
    const enter = ramp((i - before - 0.22 * duration) / (first.land - before - 0.22 * duration));
    const exit = ramp((i - braking.land) / (last.land + duration * 0.51 - braking.land));
    const gain = enter * (1 - exit) * radius * action;
    let step =
      clock?.step ??
      (i <= steps[1].land
        ? (i - first.land) / (steps[1].land - first.land)
        : 1 + (i - steps[1].land) / duration);
    if (route.rest) {
      // There is no preceding or following stride in a standing take.
      // Ease out of a quiet half-swing and decelerate after the last
      // landing. Preserve phase and its derivative into the middle steps.
      const closing = steps.length - 1;
      if (step < -0.17) step = -0.17 + 0.16 * Math.tanh((step + 0.17) / 0.16);
      if (step > closing) step = closing + 0.14 * Math.tanh((step - closing) / 0.14);
    }
    const phase = step / 2 + (lead === 'l' ? 0.5 : 0);
    if (clock && route.rhythm?.footPlacement) {
      // Ease the knee toward the midline on weight acceptance and
      // open its plane through recovery. This is an IK pole trajectory,
      // not a lateral translation of the knee joint.
      const offsets = [
        -46, -59, -62, -56, -38, -16, -4, 2, 6, 11, 17, 25, 29, 28, 24, 12, 4, 3, -8, -25,
      ];
      const weight = 0.001 * route.rhythm.footPlacement * clock.edge;
      for (const side of sides)
        targets[side].kneeOffset = weight * cycle(offsets, phase + (side === 'l' ? 0.5 : 0));
    }
    const tempo = clamp(((nominal * fps) / duration / 1.38) * effort, 0.5, 1.25);
    // Let the trunk initiate. The hands join the regular arm cycle
    // during the second step, after forward speed has built up.
    const entering =
      (route.rhythm?.startFromRest ?? 0) *
      (1 - ramp((i - first.land) / (steps[1].land - first.land)));
    const arrival = (i - before) / (first.land - before);
    const reachBack = entering * ramp(arrival / 0.87);
    const entryPhase = arrival <= 1 ? arrival : 1 + (i - first.land) / (steps[1].land - first.land);
    const start = route.rhythm?.startFromRest ?? 0;
    const opening =
      start && entryPhase < 2 ? openingRotation(lead === 'l', entryPhase, start) : undefined;
    const arms =
      (1 - 0.84 * entering) *
      radius *
      action *
      (clock?.arm ?? 1) *
      ramp((i - before - 0.3 * duration) / (first.land - before - 0.2 * duration)) *
      (1 - ramp((i - braking.land) / (last.land + duration * 0.68 - braking.land)));
    // The leading hip releases through the heel strike. A smooth odd
    // pulse gives equal and opposite responses half a stride apart.
    const w = phase * 2 * Math.PI;
    const release = -(route.rhythm?.response ?? 0) * gain * 6.76 * Math.sin(w) * Math.cos(w) ** 16;
    const roll = route.rhythm?.roll;
    const pulse = (roll?.amount ?? 0) * gain * Math.cos(w) ** 17;
    let hipYaw =
      pulse * (roll?.hipYaw ?? 0) +
      1.5 * release +
      gain *
        cycle(
          [
            6, 5.6, 4.4, 3.4, 3.9, 3.7, 2.1, 0, -2.3, -4.8, -6.1, -5.5, -4.1, -3.5, -3.9, -3.4,
            -1.9, 0.1, 2.1, 4.6,
          ],
          phase,
        );
    let hipBank =
      pulse * (roll?.hipBank ?? 0) +
      release * (1 + (roll?.releaseBank ?? 0) * (roll?.amount ?? 0)) +
      gain *
        cycle(
          [
            0.6, -0.1, -2, -3.1, -3.3, -2.3, -1.2, -0.5, -0.4, -0.6, -0.6, 0.1, 2, 3.1, 3.3, 2.3,
            1.2, 0.5, 0.4, 0.6,
          ],
          phase,
        );
    if (route.rhythm?.trunkFollow) {
      // A gradual rotation through foot contact avoids a hip pulse
      // which the opposite arm and the planted foot have to cancel.
      const follow = route.rhythm.trunkFollow;
      hipYaw = lerp(
        hipYaw,
        gain *
          (4.69 * Math.cos(w) +
            2.85 * Math.sin(w) +
            1.04 * Math.cos(3 * w) -
            0.78 * Math.sin(3 * w) +
            0.53 * Math.cos(5 * w) +
            0.28 * Math.sin(5 * w)),
        follow,
      );
      hipBank = lerp(
        hipBank,
        gain *
          (-0.34 * Math.cos(w) -
            2.07 * Math.sin(w) +
            1.14 * Math.cos(3 * w) +
            0.35 * Math.sin(3 * w)),
        follow * lerp(0.72, 0.5, roll!.reach),
      );
    }
    const yaw =
      gain * (roll?.ribYaw(w) ?? 0) +
      gain *
        cycle(
          [
            -3.1, -2.9, -2.5, -1.7, -0.4, 0.9, 2, 2.7, 3, 3.2, 3.1, 2.9, 2.5, 1.7, 0.4, -0.9, -2,
            -2.7, -3, -3.2,
          ],
          phase + 0.045,
        );
    const bank =
      gain * (roll?.ribBank(w) ?? 0) +
      gain *
        cycle(
          [
            1, 1.6, 1.9, 1.8, 1.2, 0.6, 0, -0.3, -0.5, -0.8, -1, -1.6, -1.9, -1.8, -1.2, -0.6, 0,
            0.3, 0.5, 0.8,
          ],
          phase,
        );
    const hipPitch =
      1.3 + gain * cycle([1.1, 1.8, 2.2, 1.75, 1.1, 0.5, 0.1, -0.08, 0, 0.45], phase * 2);
    const nod = cycle([0, 0.7, 1, 0.45, 0, -0.3, -0.75, -0.6, -0.5, -0.35], phase * 2);
    const lean =
      1.8 +
      (clock ? gain * (2.9 * (effort - 1) + 4.2 * clock.drive) : 0) +
      gain * (1.3 * tempo + nod) +
      2.3 * Math.sin(Math.PI * enter) ** 2 -
      0.85 * Math.sin(Math.PI * exit) ** 2 +
      5.6 * entering * ramp((arrival - 0.05) / 0.84);
    if (route.rhythm?.trunkFollow)
      follow.push({ phase, gain, strength: enter * (1 - exit), lean: lean - gain * nod, opening });
    const swing = { l: -6, r: -6 },
      bend = { l: 22, r: 22 },
      wrist = { l: 0, r: 0 },
      spread = { l: 8.4, r: 8.4 },
      armPlane = { l: 8, r: 8 };
    for (const side of sides) {
      const base = phase + (side === 'l' ? 0.5 : 0);
      // Delay the back reversal and release the arm into the next
      // contact. Keep the wrist response downstream of the elbow.
      const t = base + (clock ? 0.038 * (0.06 - 0.91 * Math.cos(2 * Math.PI * (base - 0.03))) : 0);
      const extra = route.rhythm?.favor ? (route.rhythm.favor === side ? 1.085 : 0.93) : 1;
      const drive = arms * extra;
      const advance = cycle([-1, -0.83, -0.44, 0.14, 0.68, 1, 0.81, 0.41, -0.12, -0.69], t + 0.019);
      const reach = cycle([0.02, 0, 0.13, 0.43, 0.79, 1, 0.93, 0.57, 0.27, 0.11], t + 0.043);
      swing[side] += drive * (12.6 * advance - 1.2) - reachBack * (side === lead ? 10 : 5.8);
      bend[side] += drive * (1.3 + 26.6 * reach) - reachBack * (side === lead ? 4.2 : 6.6);
      if (opening) {
        const pickup = joiningSwing(side === lead, entryPhase);
        swing[side] += start * pickup.swing;
        bend[side] += start * pickup.bend;
      }
      spread[side] += arms * (0.5 + 1.6 * advance);
      armPlane[side] += arms * (-11 + 23 * reach);
      wrist[side] = -1.5 + arms * cycle([1.8, 2.7, 1.1, -2.6, -5, -5.5, -3, -0.4, 0.8, 1.6], t);
    }
    return {
      root,
      pelvis: new Vector3(x[i], floor + 0.953 - 0.019 * gain, z[i]),
      feet: targets,
      hipPitch,
      hipYaw: hipYaw + (opening?.hipYaw ?? 0),
      hipBank: hipBank + (opening?.hipBank ?? 0),
      lean,
      yaw: yaw + (opening?.yaw ?? 0),
      bank: bank + (opening?.bank ?? 0),
      swing,
      bend,
      wrist,
      spread,
      armPlane,
      grip: 0.31 + 0.024 * gain,
      ...(clock
        ? {
            handGrip: {
              l: 0.195 + 0.031 * gain * Math.cos(2 * Math.PI * (phase - 0.07)),
              r: 0.195 - 0.031 * gain * Math.cos(2 * Math.PI * (phase - 0.07)),
            },
          }
        : {}),
    };
  });
  standingPosture(route, rows);
  // Preserve the measured phase lag between regions. Generate separate
  // local rotations and a gaze correction instead of banking the whole
  // character about its hip. The arms complete their arc on the last step.
  rows.forEach((r) => {
    r.vertebrae = Array.from({ length: 5 }, () => [0, 0, 0]);
    r.gaze = [0, 0, 0];
  });
  for (const axis of [0, 1, 2]) {
    const target = rows.map(
      (r) => [r.lean - r.hipPitch!, r.yaw - r.hipYaw, r.bank - r.hipBank][axis],
    );
    const weights = axis === 1 ? [0.12, 0.16, 0.22, 0.27, 0.23] : [0.17, 0.21, 0.25, 0.22, 0.15];
    for (const [j, w] of weights.entries()) {
      const driven = jointResponse(target, fps, 9.1 - 0.56 * j, 0.76);
      rows.forEach((r, i) => {
        r.vertebrae![j][axis] = w * driven[i];
      });
    }
    const head = jointResponse(
      rows.map((r) => [r.lean + 2.1, r.yaw * 0.89, r.bank * 0.82][axis]),
      fps,
      9.8,
      0.72,
    );
    rows.forEach((r, i) => {
      let delta = 0;
      if (route.rhythm && axis === 0) {
        const contact = stepClock(route.rhythm, i);
        delta =
          -2.0 *
          Math.sin(2 * Math.PI * contact.step) *
          ramp((i - first.lift) / duration) *
          (1 - ramp((i - braking.land) / (last.land - braking.land)));
      }
      r.gaze![axis] = -head[i] + delta;
    });
  }
  if (route.rhythm?.response) {
    // Move the chest toward the accepting foot. Equal and opposite
    // bends lower and higher on the spine shift the shoulders without
    // imposing a new roll angle on the head or ribcage.
    const rhythm = route.rhythm;
    const weights = [0.62, 0.38, 0, -0.48, -0.52];
    rows.forEach((row, i) => {
      const { step, edge } = stepClock(rhythm, i);
      const phase = step / 2 + (lead === 'l' ? 0.5 : 0);
      const tilt =
        2.4 *
        rhythm.response *
        edge *
        cycle([0.4, 1, 0.85, 0.18, 0, -0.4, -1, -0.85, -0.18, 0], phase);
      row.vertebrae!.forEach((a, j) => (a[2] += weights[j] * tilt));
    });
  }
  for (const side of sides) {
    for (const [key, frequency] of [
      ['bend', 7.3],
      ['wrist', 5.8],
    ] as const) {
      const driven = jointResponse(
        rows.map((q) => q[key]![side]),
        fps,
        frequency,
        0.73,
      );
      rows.forEach((r, i) => {
        r[key]![side] = driven[i];
      });
    }
  }
  if (route.rhythm?.trunkFollow)
    trunkFollow(rows, follow, route.rhythm.trunkFollow, fps, route.rhythm.roll.reach);
  crossingPosture(route, rows);
  return rows;
}

export function overground(sampler: PoseSampler, clip: Clip, options: WalkOptions) {
  const p = clip.project;
  p.physicalModel = {
    trunk: 'regional',
    dynamicsStep: 'sample',
    ...(options.rhythm?.footPlacement || options.rhythm?.startFromRest
      ? { soleProfile: 'contour' as const }
      : {}),
    ...p.physicalModel,
  };
  const { cfg: initial, shoes } = initializeBody(sampler, clip);
  if (initial.loads.length || initial.payloads.length || initial.soles)
    throw Error(
      'Start with an unloaded body on standard soles, without preassigned payloads or forces. Use walk.carry for a case.',
    );
  const floor = initial.floorY;
  const s = Math.max(2, initial.substeps);
  const route = footfalls(options, p.fps, p.end, floor, s);
  const refineFeet = rollFeet(sampler, shoes, route, s);
  const { offset, cycle, nominal, duration, travel } = route;
  if (cycle && initial.air.windKeys?.length) throw Error('Use steady wind for a repeating walk.');
  const contacts = route.contacts
    .filter((c) => c.to >= offset && c.from <= offset + p.end)
    .map((c) => ({
      ...c,
      from: Math.max(c.from - offset, 0),
      to: Math.min(c.to - offset, p.end),
    }));
  setContacts(p, contacts);
  if (route.crossing) p.physicalModel!.obstacles = [...initial.obstacles, route.crossing.box];
  if (options.carry) p.physicalModel!.payloads = [carryLoad(options.carry)];
  const cfg = physicalSettings(sampler, clip, p.physicalModel!);
  const pressure = groundPath(route, shoes, s).slice(offset * s, (offset + p.end) * s + 1);
  const delta = cycle ? new Vector3(0, 0, travel) : undefined;
  if (delta) pressure[pressure.length - 1] = pressure[0].clone().add(delta);
  const a = pressure.map(() => cfg.gravityMps2),
    h = pressure.map(() => 0.94);
  const path = (key: 'x' | 'z') =>
    delta
      ? periodicSupport(
          h,
          a,
          pressure.map((pt, i) => pt[key] * a[i]),
          1,
          p.fps * s,
          delta[key],
        )
      : pressurePath(
          pressure.map((pt) => pt[key]),
          h,
          a,
          p.fps * s,
        );
  const x = path('x'),
    z = path('z');
  const extend = (v: ArrayLike<number>, advance: number) =>
    route.feet.map((_, i) => {
      const j = i - offset;
      if (!cycle) return v[j * s];
      const phase = ((j % p.end) + p.end) % p.end;
      return v[phase * s] + Math.floor(j / p.end) * advance;
    });
  const rows = posture(route, extend(x, 0), extend(z, travel), floor, p.fps).slice(
    offset,
    offset + p.end + 1,
  );
  if (route.curve) {
    // Put heading first. An XYZ Euler root passes through its singular
    // position at a quarter-turn, flipping the other two curves at once.
    p.tracks.root.rotationOrder = 'YXZ';
    orientWalk(route.curve, rows, travel, p.fps, cfg.gravityMps2);
  }
  if (options.carry) stageCarry(rows, options.carry, cfg, p.fps, cycle);
  if (cycle) {
    rows.forEach((row, i) => {
      row.root.z = (travel * i) / p.end;
    });
    const { root, pelvis, feet } = rows[p.end];
    rows[p.end] = { ...rows[0], root, pelvis, feet };
  }
  const controls = blockBody(sampler, clip, shoes, rows);
  fitWristPath(sampler, clip, route, options.carry?.side);
  smoothBodyTracks(p, controls, cycle && !!route.rhythm);
  const footTargets = refineFeet(clip);
  const carry = options.carry
    ? fitGrip(sampler, clip, rows, options.carry, cfg, s, delta)
    : undefined;
  const fit = massTargets(sampler, clip, cfg, s);
  const samples = pressure.map((goal, i) => ({
    goal,
    height: fit.origin.y - floor - 0.044,
    x: x[i],
    z: z[i],
  }));
  // Toe timing tapers on shorter steps. The knee can still catch
  // abruptly near extension, so fit the heel independently of stride
  // length. At low sample rates avoid putting a full pitch correction
  // into one interval on either side of a repeating contact.
  const timing = route.rhythm;
  const coordination = timing ? timing.trunkFollow * timing.footRoll * timing.stanceFit : 0;
  const resolution = ramp((p.fps * s - 60) / 36);
  const roll = Math.max(timing?.roll.amount ?? 0, coordination * lerp(0.91, 1, resolution));
  const refit =
    roll || route.crossing
      ? 'rolling'
      : route.rest
        ? 'standing'
        : route.rhythm?.transfer || route.rhythm?.response
          ? 'guided'
          : undefined;
  const result = solveSupport(
    fit,
    samples,
    cfg,
    p.fps,
    s,
    false,
    walkingHeight(sampler, clip, route, floor, s),
    delta,
    route.rhythm ? strikeBalance(sampler, clip, route, s) : undefined,
    refit,
    roll || route.crossing
      ? {
          trunkFollow: route.rhythm?.trunkFollow,
          refineLanding: () =>
            settleHeel(
              sampler,
              shoes,
              fit,
              footTargets,
              p.fps * s,
              cycle,
              roll || 1,
              (coordination * (1 + 2 * resolution)) / 3,
            ),
        }
      : undefined,
  );
  if (result.heelCorrectionDeg) refineFeet(clip);
  if (options.carry) {
    const prop = attachCase(p, options.carry);
    p.physicalModel!.payloads![0].box!.prop = prop;
    controls.push(prop);
  }
  if (route.crossing) {
    const prop = attachBeam(p, route.crossing.box);
    p.physicalModel!.obstacles = [...initial.obstacles, { ...route.crossing.box, prop }];
    controls.push(prop);
  }
  if (refit && (s > 2 || refit === 'rolling')) smoothBodyTracks(p, controls, cycle, s);
  const heights = fit.rows.map((r) => r.com.y);
  if (cycle) p.loop = { enabled: true, start: 0, end: p.end };
  return {
    controls,
    steps: visibleSteps(route, p.end),
    contacts,
    travel: xyz(route.curve?.center(travel) ?? new Vector3(0, 0, travel)),
    drive: {
      model: 'overground-v1',
      ...(route.rest ? { rest: route.rest } : {}),
      ...(route.crossing ? { crossing: route.crossing } : {}),
      ...(carry ? { carry } : {}),
      ...(route.curve
        ? {
            turn: { yawDeg: route.curve.yawDeg, fromM: route.curve.fromM, toM: route.curve.toM },
            pathLengthM: round(travel),
          }
        : {}),
      ...(route.rhythm
        ? {
            rhythm: {
              seed: route.rhythm.seed,
              variation: route.rhythm.variation,
              favor: route.rhythm.favor,
              ...(route.rhythm.wristTravelM === undefined
                ? { armSwing: route.rhythm.armSwing }
                : { wristTravelM: route.rhythm.wristTravelM }),
              ...(route.rhythm.stanceFit
                ? {
                    stanceFit: route.rhythm.stanceFit,
                    effectiveStanceFit: round(route.rhythm.response),
                  }
                : {}),
              ...(route.rhythm.startFromRest ? { startFromRest: route.rhythm.startFromRest } : {}),
              ...(route.rhythm.footPlacement ? { footPlacement: route.rhythm.footPlacement } : {}),
              ...(route.rhythm.trunkFollow
                ? {
                    trunkFollow: route.rhythm.trunkFollow,
                    ...(coordination ? { heelFit: round(roll) } : {}),
                  }
                : {}),
              ...(route.rhythm.footRoll
                ? {
                    footRoll: route.rhythm.footRoll,
                    effectiveFootRoll: round(route.rhythm.roll.amount),
                  }
                : {}),
              ...(route.rhythm.transfer ? { transfer: route.rhythm.transfer } : {}),
            },
          }
        : {}),
      cycle,
      massKg: cfg.totalKg,
      stepLengthM: round(nominal),
      stepsPerMinute: round((60 * p.fps) / duration),
      cruiseMps: round((nominal * p.fps) / duration),
      verticalRangeMm: round((Math.max(...heights) - Math.min(...heights)) * 1000),
      ...result,
    },
  };
}

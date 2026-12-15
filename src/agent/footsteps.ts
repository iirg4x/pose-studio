import { MathUtils, Vector3 } from 'three';
import type { V3 } from '../core/model';
import {
  blockBody,
  flat,
  footprint,
  initializeBody,
  setContacts,
  type SoleGoal,
  type Staging,
} from './bodyAuthoring';
import { pressurePath, windAt } from './centroidal';
import { horizontal, xyz } from './contactGeometry';
import { demand } from './motionAudit';
import { Observer } from './motionObservations';
import {
  physicalSettings,
  range,
  shape,
  sides,
  vector,
  type Contact,
  type Side,
} from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { centerSupport, movePelvis, observations } from './stabilize';
import { arc, smooth, vec } from './worldTracks';
import { smoothBodyTracks } from './spline';
import { articulate } from './spinalDrive';
import { strideDrive } from './stepDrive';
import { followStride } from './strideBalance';
import { overground } from './overground';
import { planWalk } from './planWalk';
import type { Carry } from './carry';
import type { StepOver } from './crossing';
import type { WalkingRest } from './walkRest';
import type { WalkingTurn } from './walkCurve';
import type { WalkingRhythm } from './walkRhythm';

export interface Step {
  side: Side;
  lift: number;
  land: number;
  to: V3;
  yawDeg?: number;
  clearance?: number;
}
export interface WalkOptions {
  drive?: 'spring' | 'timed' | 'overground';
  cycle?: boolean;
  rhythm?: WalkingRhythm;
  turn?: WalkingTurn;
  carry?: Carry;
  rest?: WalkingRest;
  stepOver?: StepOver;
  stiffnessNpm?: number;
  dampingNsPm?: number;
  steps: Step[] | number | 'auto';
  distance?: number;
  lead?: Side;
  clearance?: number;
  stanceWidth?: number;
}
const { clamp, lerp, degToRad } = MathUtils;
const opposite = (s: Side): Side => (s === 'l' ? 'r' : 'l');

function schedule(options: WalkOptions, floor: number, end: number, width: number) {
  const { steps, distance, lead = 'l', clearance = 0.071 } = options;
  range(clearance, 'clearance', 0.005, 0.5);
  if (typeof steps === 'number') {
    if (
      !Number.isInteger(steps) ||
      steps < 2 ||
      steps > 80 ||
      !sides.includes(lead) ||
      distance === undefined
    )
      throw Error('Use at least two steps, a distance in metres and a starting side.');
    range(distance, 'distance', -50, 50);
    const stride = distance / (steps - 1);
    const period = end / (steps + 1.28);
    return Array.from({ length: steps }, (_, i): Step => {
      const side = i % 2 === 0 ? lead : opposite(lead);
      return {
        side,
        lift: Math.round(((options.drive === 'spring' ? 0.77 : 0.81) + i) * period),
        land: Math.round(((options.drive === 'spring' ? 1.51 : 1.47) + i) * period),
        to: footprint(side, floor, width, 0.072 + Math.min(i + 1, steps - 1) * stride).toArray(),
        clearance,
      };
    });
  }
  if (
    !Array.isArray(steps) ||
    !steps.length ||
    steps.length > 160 ||
    distance !== undefined ||
    options.lead !== undefined
  )
    throw Error('Use an explicit list of steps, or a step count and distance.');
  return steps.map((step) => ({ ...step, clearance: step?.clearance ?? clearance }));
}

export function walk(sampler: PoseSampler, clip: Clip, options: WalkOptions) {
  if (options.steps === 'auto') {
    if (options.drive !== 'overground')
      throw Error('Use the overground drive for automatic step counts.');
    if (options.stiffnessNpm !== undefined || options.dampingNsPm !== undefined)
      throw Error('Use the spring drive for an adjustable stance spring.');
    const { fps, end, physicalModel } = clip.project;
    const planned = planWalk(
      { ...options, steps: undefined },
      fps,
      end,
      physicalModel?.floorY ?? 0,
    );
    return overground(sampler, clip, planned.operation);
  }
  if (options.drive === 'overground') return overground(sampler, clip, options);
  if (options.stepOver !== undefined)
    throw Error('Use the overground drive to step over an obstacle.');
  if (options.rest !== undefined) throw Error('Use the overground drive for a standing rest.');
  if (options.carry !== undefined) throw Error('Use the overground drive for a one-handed carry.');
  if (options.turn !== undefined) throw Error('Use the overground drive for a curved route.');
  if (options.rhythm !== undefined) throw Error('Use the overground drive for variable footfalls.');
  if (options.cycle !== undefined) throw Error('Use the overground drive for a walking cycle.');
  const spring = options.drive === 'spring';
  if (options.drive !== undefined && !spring && options.drive !== 'timed')
    throw Error('Choose overground, spring or timed steps.');
  if (!spring && (options.stiffnessNpm !== undefined || options.dampingNsPm !== undefined))
    throw Error('Specify the spring drive for stiffness or damping.');
  if (spring)
    clip.project.physicalModel = {
      trunk: 'regional',
      dynamicsStep: 'sample',
      ...clip.project.physicalModel,
    };
  const { cfg: initial, shoes } = initializeBody(sampler, clip),
    p = clip.project;
  const { floorY: floor, gravityMps2: g } = initial;
  const width = range(options.stanceWidth ?? (spring ? 0.164 : 0.21), 'stanceWidth', 0.14, 0.6) / 2;
  const steps = schedule(options, floor, p.end, width);
  let previous = 0;
  for (const step of steps) {
    shape(step, ['side', 'lift', 'land', 'to', 'clearance', 'yawDeg']);
    if (
      !sides.includes(step.side) ||
      !Number.isInteger(step.lift) ||
      !Number.isInteger(step.land) ||
      step.lift <= previous ||
      step.land - step.lift < 3 ||
      step.land >= p.end
    )
      throw Error(
        'Use ordered, nonoverlapping swings of at least three frames, with double support between them.',
      );
    vector(step.to, 'footprint');
    if (Math.abs(step.to[1] - floor) > 1e-6) throw Error('Footprints must be on floorY.');
    if (step.clearance !== undefined) range(step.clearance, 'clearance', 0.005, 0.5);
    if (step.yawDeg !== undefined) range(step.yawDeg, 'yawDeg', -75, 75);
    previous = step.land;
  }

  const marks = { l: footprint('l', floor, width), r: footprint('r', floor, width) };
  if (spring && (initial.loads.length || initial.payloads.length))
    throw Error('Use a free body for the spring walk. Add explicit loads on a separate take.');
  const drive = spring ? strideDrive(initial, p.fps, p.end, steps, options) : undefined;
  const start = { l: 0, r: 0 },
    yaw = { l: 0, r: 0 };
  const contacts: Contact[] = [];
  const feet: Record<Side, SoleGoal>[] = [];
  const pressure: Vector3[] = [],
    bob: number[] = [];
  const fixed = (s: Side): SoleGoal => ({ ...flat(marks[s]), yaw: yaw[s] });
  const contact = (s: Side, to: number) =>
    contacts.push({
      effector: s === 'l' ? 'foot_l' : 'foot_r',
      from: start[s],
      to,
      target: marks[s].toArray(),
      patch: 'roll',
      yawDeg: yaw[s],
    });
  const center = () =>
    marks.l
      .clone()
      .lerp(marks.r, 0.5)
      .add(new Vector3(0, 0, -0.045));
  const onFoot = (s: Side, z: number) =>
    marks[s]
      .clone()
      .add(new Vector3(0, 0, z).applyAxisAngle(new Vector3(0, 1, 0), degToRad(yaw[s])));
  let lastFrame = 0,
    lastPressure = center();
  const transfer = (to: number, target: Vector3) => {
    for (let f = lastFrame; f <= to; f++) {
      const t = to === lastFrame ? 1 : (f - lastFrame) / (to - lastFrame);
      feet[f] = { l: fixed('l'), r: fixed('r') };
      pressure[f] = lastPressure.clone().lerp(target, smooth(t));
      bob[f] = 0;
    }
  };
  for (const step of steps) {
    const s = step.side,
      other = opposite(s),
      sign = s === 'l' ? 1 : -1;
    const mark = vec(step.to),
      delta = mark.clone().sub(marks[s]);
    const direction = Math.sign(delta.z);
    const reach = horizontal(delta).length();
    const rear = onFoot(other, -0.039 - 0.033 * direction);
    const front = onFoot(other, -0.039 + 0.061 * direction);
    transfer(step.lift, rear);
    contact(s, step.lift);
    for (let f = step.lift; f <= step.land; f++) {
      const t = (f - step.lift) / (step.land - step.lift),
        u = smooth(t);
      const travel = marks[s].clone().lerp(mark, u);
      travel.x += sign * arc(t) * Math.min(0.021, reach * 0.05);
      const pitch = direction * arc(t) * (0.54 - t) * Math.min(96, reach * 172);
      const goal: SoleGoal = {
        mark: travel,
        lift: step.clearance! * arc(t),
        pitch,
        yaw: lerp(yaw[s], step.yawDeg ?? 0, u),
      };
      feet[f] = { l: fixed('l'), r: fixed('r'), [s]: goal };
      pressure[f] = rear.clone().lerp(front, smooth(t));
      bob[f] = arc(t);
    }
    marks[s] = mark;
    yaw[s] = step.yawDeg ?? 0;
    start[s] = step.land;
    lastFrame = step.land;
    lastPressure = front;
  }
  transfer(p.end, center());
  for (const s of sides) contact(s, p.end);
  // Rotate around the outgoing toe edge and the incoming heel. During flight
  // interpolate the two ankle heights, avoiding a cusp as the shoe levels out.
  steps.forEach((step, index) => {
    const s = step.side,
      shoe = shoes[s];
    const prev = steps[index - 1]?.land ?? 0,
      next = steps[index + 1]?.lift ?? p.end;
    const rollFrames = Math.min(
      Math.round((step.lift - prev) * (drive ? 0.8 : 0.65)),
      Math.round(p.fps * 0.15),
    );
    const settleFrames = Math.min(
      Math[drive ? 'round' : 'floor']((next - step.land) * (drive ? 0.5 : 0.35)),
      Math.round(p.fps * 0.1),
    );
    const direction = Math.sign(step.to[2] - feet[step.lift][s].mark.z);
    const push =
      direction *
      (drive
        ? Math.min(index === 0 ? 12 : 23, (190 * rollFrames) / p.fps)
        : Math.min(index === 0 ? 8 : 15, 950 * (rollFrames / p.fps) ** 2));
    const strike =
      -direction *
      (drive
        ? Math.min(index === steps.length - 1 ? 5 : 9, (125 * settleFrames) / p.fps)
        : Math.min(index === steps.length - 1 ? 4 : 7, 1050 * (settleFrames / p.fps) ** 2));
    const height = (deg: number) =>
      -(deg > 0 ? shoe.toe : shoe.heel)
        .clone()
        .applyQuaternion(shoe.rest)
        .applyAxisAngle(shoe.right, degToRad(deg)).y;
    for (let i = step.lift - rollFrames; i <= step.land + settleFrames; i++) {
      const g = feet[i][s];
      g.roll = true;
      if (i <= step.lift) g.pitch = push * smooth(1 - (step.lift - i) / (rollFrames || 1));
      else if (i >= step.land) g.pitch = strike * smooth(1 - (i - step.land) / (settleFrames || 1));
      else {
        const t = (i - step.lift) / (step.land - step.lift),
          u = smooth(t);
        g.pitch = drive
          ? lerp(push, strike, smooth(clamp((t - 0.12) / 0.8, 0, 1))) +
            direction * 5 * arc(clamp(t / 0.65, 0, 1))
          : lerp(push, strike, u) + arc(t) * direction * 3;
        g.swingHeight = lerp(height(push), height(strike), u);
        if (drive) {
          // Smooth the transition between the two limiting sole edges.
          // Respect clearance throughout the early toe drop, even in a
          // short swing. A hard max adds a vertical acceleration spike.
          const extra = 0.012 * arc(t);
          const safe = (a: number, b: number) => (a + b + Math.hypot(a - b, extra)) * 0.5;
          g.swingHeight = safe(
            g.swingHeight + 0.012 * arc(clamp(t / 0.67, 0, 1)),
            height(g.pitch) - g.lift * 0.55,
          );
        }
      }
    }
  });
  setContacts(p, contacts);
  const cfg = physicalSettings(sampler, clip, p.physicalModel!);
  const heights = pressure.map((_, i) => (drive?.rows[i] ? 0.975 + drive.rows[i].y : 0.99));
  const vertical = heights.map((_, i) => (drive ? drive.rows[i].n / cfg.totalKg : g));
  const path = (axis: 'x' | 'z') =>
    pressurePath(
      pressure.map((v) => v[axis]),
      heights,
      vertical,
      p.fps,
    );
  // The first pressure excursion pushes the body toward the support leg. A
  // matching braking excursion lets the take finish close to a neutral stance.
  for (const [start, end, index] of [
    [0, steps[0].lift, 0],
    [lastFrame, p.end, p.end],
  ]) {
    const shape = pressure.map((_, i) =>
      i < start || i > end ? 0 : arc((i - start) / (end - start)),
    );
    const gain = pressurePath(shape, heights, vertical, p.fps)[index];
    if (gain < 1e-6) continue;
    const shift = clamp((pressure[index].x - path('x')[index]) / gain, -width * 0.86, width * 0.86);
    pressure.forEach((v, i) => {
      v.x += shift * shape[i];
    });
  }
  const x = path('x'),
    z = path('z');
  const origin = feet[0].l.mark.clone().lerp(feet[0].r.mark, 0.5);
  const travel = feet[p.end].l.mark.clone().lerp(feet[p.end].r.mark, 0.5).sub(origin);
  // Carry pelvis rotation and arm momentum through double support. Direct
  // use of the ankle separation freezes both controllers between steps.
  const transfers = [
    { at: 0, extent: 0 },
    ...steps.map((step, i) => {
      const pair = feet[step.land];
      const next = steps[i + 1]?.lift ?? p.end;
      return {
        at: (step.land + next) * 0.5,
        extent: clamp((pair.l.mark.z - pair.r.mark.z) / 0.475, -1.25, 1.25),
      };
    }),
    { at: p.end, extent: 0 },
  ];
  const rotationPhase = (frame: number) => {
    const i = transfers.findIndex((t) => t.at >= frame);
    if (i <= 0) return 0;
    const a = transfers[i - 1],
      b = transfers[i];
    const u = (frame - a.at) / (b.at - a.at);
    return lerp(a.extent, b.extent, 0.5 - 0.5 * Math.cos(Math.PI * u));
  };
  const poses: Staging[] = feet.map((targets, i) => {
    const stride = drive
      ? rotationPhase(i)
      : clamp((targets.l.mark.z - targets.r.mark.z) / 0.42, -1.3, 1.3);
    // Smooth the torso response over physical time. It should not jump to the
    // new pressure point as quickly as load transfers between the two feet.
    const radius = Math.max(1, Math.round(p.fps * 0.12));
    let bias = 0,
      total = 0;
    for (let j = -radius; j <= radius; j++) {
      const k = clamp(i + j, 0, p.end),
        w = 1 + Math.cos((Math.PI * j) / (radius + 1));
      bias += w * (pressure[k].x - x[k]);
      total += w;
    }
    const side = clamp(bias / (width * total), -1, 1);
    const speed = (z[Math.min(p.end, i + 1)] - z[Math.max(0, i - 1)]) * p.fps * 0.5;
    const u = smooth(i / p.end);
    const root = new Vector3(travel.x * u, floor, z[i] - z[0] + u * (travel.z - z[p.end] + z[0]));
    const settle =
      smooth(Math.min(1, i / Math.max(1, steps[0].lift))) *
      smooth(Math.min(1, (p.end - i) / Math.max(1, p.end - steps.at(-1)!.land)));
    const pelvis = new Vector3(x[i], floor + 0.944 - 0.044 * settle + 0.034 * bob[i], z[i] - 0.006);
    if (drive) {
      const r = drive.rows[i];
      const compression = clamp(-r.y / 0.047, 0, 1.35);
      const wind = windAt(cfg.air, i).z - speed;
      const drag = 0.5 * cfg.air.densityKgM3 * cfg.air.dragAreaM2 * wind * Math.abs(wind);
      const brace = -MathUtils.radToDeg(Math.atan2(drag, cfg.totalKg * g));
      pelvis.y = floor + 0.949 + r.y;
      return {
        root,
        pelvis,
        feet: targets,
        lean: 3 + 2.2 * speed + 3.3 * compression + brace,
        hipPitch: 1.7 + 1.4 * compression + 0.28 * brace,
        curl: 0.18 * compression,
        yaw: stride * 9.2,
        hipYaw: -stride * 7.7,
        bank: -3.2 * side,
        hipBank: 3.0 * side,
        swing: { l: -6.5 - 20 * stride, r: -6.5 + 20 * stride },
        bend: { l: 24 - 11 * stride, r: 24 + 11 * stride },
        grip: 0.37 + 0.075 * compression,
      };
    }
    return {
      root,
      pelvis,
      feet: targets,
      lean: 3 + clamp(speed * 2.4, -3, 5),
      yaw: stride * 6,
      bank: -side * 2.6,
      hipYaw: -stride * 6.5,
      hipBank: -side * 3.2,
      swing: { l: -4 - 17 * stride, r: -4 + 17 * stride },
      bend: { l: 24 - 8 * stride, r: 24 + 8 * stride },
      grip: 0.44 + 0.045 * bob[i],
    };
  });
  if (drive) {
    const dd = (v: number[], i: number) =>
      (v[Math.max(0, i - 1)] - 2 * v[i] + v[Math.min(p.end, i + 1)]) * p.fps ** 2;
    articulate(
      poses,
      cfg,
      p.fps,
      drive.rows.map((r, i) => new Vector3(dd(x, i), r.a, dd(z, i))),
    );
  }
  const controls = blockBody(sampler, clip, shoes, poses);
  if (drive) {
    smoothBodyTracks(p, controls);
    const result = followStride(sampler, clip, cfg, drive, pressure, x, z);
    return {
      controls,
      steps,
      contacts,
      travel: xyz(travel),
      drive: {
        model: 'stance-spring-v1',
        integrationHz: drive.hz,
        massKg: cfg.totalKg,
        stiffnessNpm: drive.k,
        dampingNsPm: drive.c,
        peakNormalN: Math.max(...drive.dense.map((r) => r.n)),
        ...result,
      },
    };
  }
  movePelvis(
    sampler,
    clip,
    poses.map(() => new Vector3()),
    0.006,
  );
  // Re-evaluate full segment inertia, including the arms and the actual IK solution.
  // The first pass predicts the path. Later passes reduce pressure error on the solved rig.
  for (let pass = 0; pass < 4; pass++) {
    const rows = observations(sampler, clip, cfg);
    if (!centerSupport(sampler, clip, cfg, rows, pressure).length) break;
  }
  smoothBodyTracks(p, controls);
  // The pressure path is known at display keys. A heel/toe transition can narrow
  // the polygon *between* keys. Feed that measured residual back into both
  // adjacent pressure targets, keeping the lower-error pass.
  const inspect = () => {
    const n = cfg.substeps;
    const observer = new Observer(sampler, clip, cfg);
    const dense = Array.from({ length: p.end * n + 1 }, (_, i) => observer.read(i / n, false));
    const correction = pressure.map(() => new Vector3());
    let outside = 0;
    for (let i = 1; i < dense.length - 1; i++) {
      const w = demand(dense, i, p.fps * n, cfg, false, Math.min(i, n, dense.length - 1 - i));
      if (!w?.pressure || !w.cop || w.pressure.margin >= 0.006) continue;
      outside = Math.max(outside, -w.pressure.margin);
      const row = dense[i];
      const center = row.support
        .reduce((v, q) => v.add(q), new Vector3())
        .divideScalar(row.support.length);
      const move = w.pressure.projected
        .clone()
        .sub(w.cop)
        .add(center.sub(w.pressure.projected).clampLength(0, 0.012));
      const lo = Math.floor(row.frame),
        fraction = row.frame - lo;
      correction[lo].addScaledVector(move, ((1 - fraction) * 2) / n);
      correction[lo + 1].addScaledVector(move, (fraction * 2) / n);
    }
    return { outside, correction, rows: dense.filter((_, i) => i % n === 0) };
  };
  let observed = inspect();
  for (let pass = 0; pass < 3 && observed.outside > 0.0001; pass++) {
    const backup = structuredClone(p.tracks.hips);
    const revised = observed.rows.map((_, i) => {
      const cop = demand(observed.rows, i, p.fps, cfg)?.cop;
      return (cop ?? pressure[i].clone()).add(observed.correction[i].clampLength(0, 0.025));
    });
    centerSupport(sampler, clip, cfg, observed.rows, revised);
    smoothBodyTracks(p, ['hips']);
    const after = inspect();
    if (after.outside >= observed.outside) {
      p.tracks.hips = backup;
      break;
    }
    observed = after;
  }
  return { controls, steps, contacts, travel: xyz(poses[p.end].root.clone().sub(poses[0].root)) };
}

import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { isProp } from '../core/assets';
import { CONTROLS, type ControlId } from '../core/controls';
import { activeAnimationLayer } from '../core/layers';
import { controlParent, limbMode, sample } from '../core/model';
import { trackFrames } from '../core/timelineKeys';
import { keyControl, requireControl, type KeyPatch } from './keys';
import { ankleRoll, kneePole, soleVertices, stances, sweep, swings, type Soles } from './gait';
import { angularResponse, jointResponse, supportedPath } from './physics';
import { type Clip, type PoseSampler } from './poseSampler';

export interface BalanceOptions {
  strength?: number;
  gait?: 'run';
  runHips?: 'authored';
  soles?: Soles;
  support?: Array<{ frame: number; left: number; right: number }>;
  carry?: { control: ControlId; side: 'l' | 'r' };
}

const sides = ['l', 'r'] as const;
const spine = ['spine_01', 'spine_02', 'chest', 'spine_04', 'spine_05'] as const;
const neck = ['neck_01', 'neck_02'] as const;
const driven = [...spine, ...neck, 'shoulder_l', 'shoulder_r'] as const;
const { clamp, degToRad } = MathUtils;
const rotation = (pitch: number, yaw: number, roll: number) =>
  new Quaternion().setFromEuler(new Euler(degToRad(pitch), degToRad(yaw), degToRad(roll), 'YXZ'));
const fraction = (rotation: Quaternion, scale: number) => new Quaternion().slerp(rotation, scale);
const relative = (q: Quaternion, offset: Quaternion) =>
  q.clone().invert().multiply(offset).multiply(q);

/** Measure the animated, IK-solved skeleton in the root's coordinates. A different
 * rig can change the bind rotations, distances and offsets independently. */
function measure(sampler: PoseSampler, clip: Clip, f: number) {
  const values = sampler.solve(clip, f);
  const rootQ = new Quaternion(...values.root.q).invert();
  const rootP = new Vector3(...values.root.p);
  const { rig } = sampler;
  const pos = (name: string) => rig.position(name).sub(rootP).applyQuaternion(rootQ);
  const q = (name: string) =>
    rig.bones.get(name)!.getWorldQuaternion(new Quaternion()).premultiply(rootQ).normalize();
  const bind = (name: string) => new Vector3().setFromMatrixPosition(rig.rest.get(name)!.world);
  const axis = (name: string) =>
    q(name)
      .multiply(
        new Quaternion()
          .setFromRotationMatrix(
            rig.rest.get(name)!.world.clone().extractRotation(rig.rest.get(name)!.world),
          )
          .invert(),
      )
      .normalize();
  const pelvis = pos('pelvis'),
    chest = axis('spine_05'),
    undoChest = chest.clone().invert();
  const gaze = new Vector3(0, 0, 1).applyQuaternion(axis('head')).applyQuaternion(undoChest);
  const leg =
    bind('calf_l').distanceTo(bind('foot_l')) + bind('calf_l').distanceTo(bind('thigh_l'));
  const arm =
    bind('lowerarm_l').distanceTo(bind('hand_l')) +
    bind('lowerarm_l').distanceTo(bind('upperarm_l'));
  if (!(arm > 1e-6 && leg > 1e-6))
    throw Error('Balance needs a rig with articulated arms and legs.');
  function side(s: 'l' | 'r') {
    const at = pos('upperarm_' + s);
    const hand = pos('hand_' + s)
      .sub(at)
      .applyQuaternion(undoChest)
      .divideScalar(arm);
    const elbow = pos('lowerarm_' + s)
      .sub(at)
      .applyQuaternion(undoChest)
      .divideScalar(arm);
    const ankle = pos('foot_' + s);
    const thigh = pos('thigh_' + s),
      knee = pos('calf_' + s);
    const span =
      bind('calf_' + s).distanceTo(bind('foot_' + s)) +
      bind('calf_' + s).distanceTo(bind('thigh_' + s));
    return {
      at,
      ankle,
      boot: axis('foot_' + s),
      hand,
      elbow,
      thigh,
      knee,
      span,
      lift: (ankle.y - bind('foot_' + s).y) / leg,
    };
  }
  const l = side('l'),
    r = side('r');
  const rotations = new Map<ControlId, Quaternion>(driven.map((id) => [id, q(CONTROLS[id].bone!)]));
  rotations.set('hips', q('pelvis'));
  for (const s of sides) rotations.set(s === 'l' ? 'upperarm_l' : 'upperarm_r', q('upperarm_' + s));
  const hips = axis('pelvis'),
    parent = q('root');
  // Broad mass groups: trunk and head, pelvis, two legs and two arm assemblies.
  const mass = pos('spine_05')
    .multiplyScalar(0.28)
    .addScaledVector(pos('head'), 0.1)
    .addScaledVector(pelvis, 0.24);
  for (const s of sides) {
    const b = s === 'l' ? l : r;
    mass
      .addScaledVector(b.thigh, 0.045)
      .addScaledVector(b.knee, 0.06)
      .addScaledVector(b.ankle, 0.025)
      .addScaledVector(b.at, 0.018)
      .addScaledVector(pos('lowerarm_' + s), 0.023)
      .addScaledVector(pos('hand_' + s), 0.019);
  }
  return {
    rotations,
    l,
    r,
    chest,
    pelvis,
    hips,
    parent,
    mass,
    width: bind('thigh_l').distanceTo(bind('thigh_r')),
    leg,
    gaze,
    global: rig.position('pelvis'),
    rootQ,
  };
}

type Observation = ReturnType<typeof measure>;

/** Contact and inertial terms are dimensionless. Positive Z is forwards,
 * positive X points towards the character's left. */
function forces(
  samples: Observation[],
  fps: number,
  periodic: boolean,
  schedule: BalanceOptions['support'],
  travel: Vector3,
) {
  const n = samples.length;
  const get = (i: number) => samples[periodic ? ((i % n) + n) % n : clamp(i, 0, n - 1)];
  const step = Math.max(1, Math.round(fps / 18));
  const dt = step / fps;
  const floor = Math.min(...samples.map((row) => Math.min(row.l.lift, row.r.lift)));
  const support = (height: number) => 1 - MathUtils.smoothstep(height - floor, 0.018, 0.155);
  const walk = (i: number) =>
    get(i)
      .global.clone()
      .addScaledVector(travel, periodic ? Math.floor(i / n) : 0);
  let k = 0;
  return samples.map(({ pelvis, leg, l, r, gaze, global, rootQ, chest }, i) => {
    const prev = get(i - step),
      next = get(i + step);
    const boundary = !periodic && (i < step || i + step >= n);
    const accel = boundary
      ? new Vector3()
      : walk(i - step)
          .add(walk(i + step))
          .addScaledVector(global, -2)
          .applyQuaternion(rootQ)
          .multiplyScalar(1 / (9.81 * dt * dt));
    const contacts = [support(l.lift), support(r.lift)];
    if (schedule) {
      while (k + 1 < schedule.length - 1 && schedule[k + 1].frame <= i) k++;
      const a = schedule[k],
        b = schedule[k + 1],
        t = MathUtils.smoothstep(i, a.frame, b.frame);
      contacts[0] = MathUtils.lerp(a.left, b.left, t);
      contacts[1] = MathUtils.lerp(a.right, b.right, t);
    }
    const sum = contacts[0] + contacts[1];
    const load = (contacts[0] - contacts[1]) / Math.max(1, sum);
    const plant = Math.max(...contacts);
    const weight = clamp((pelvis.x - (l.ankle.x + r.ankle.x) * 0.5) / leg, -0.22, 0.22);
    const stride = clamp((l.ankle.z - r.ankle.z) / leg, -1, 1);
    const press = clamp(1 - (pelvis.y - Math.min(l.ankle.y, r.ankle.y)) / leg, 0, 0.42) * plant;
    const turn = new Vector3(0, 0, 1)
      .applyQuaternion(prev.chest.clone().invert())
      .applyQuaternion(next.chest);
    const yawRate = clamp(Math.atan2(turn.x, turn.z) / (2 * dt), -4, 4);
    const speed = clamp((next.pelvis.y - prev.pelvis.y) / (2 * dt * leg), -2, 2);
    const impact = clamp(accel.y, -1.1, 1.65) * plant;
    const twist = clamp(Math.atan2(gaze.x, gaze.z), -0.84, 0.84);
    const response = {
      pitch: press * 17 + 3.2 * impact - 1.4 * speed - 2.8 * clamp(accel.z, -1, 1) - gaze.y * 3,
      yaw: stride * (1.8 + 7 * plant) + twist * 10 - yawRate * 0.72 + (r.hand.z - l.hand.z) * 3,
      bank: -load * 4.8 - weight * 29 + clamp(accel.x, -1, 1) * 2.6 + (r.hand.y - l.hand.y) * 3,
    };
    function shoulder(s: 'l' | 'r') {
      const { hand, elbow } = s === 'l' ? l : r;
      const sign = s === 'l' ? 1 : -1;
      const swing = (next[s].hand.z - prev[s].hand.z) / (2 * dt);
      const elevation = (next[s].hand.y - prev[s].hand.y) / (2 * dt);
      return {
        forward: clamp(
          hand.z * 13 +
            elbow.z * 12 -
            sign * stride * 9 -
            sign * yawRate * 2.5 +
            clamp(swing, -3, 3) * 1.4 +
            press * 12,
          -17,
          22,
        ),
        lift: clamp(
          (hand.y + 0.58) * 9 +
            (elbow.y + 0.38) * 7 +
            sign * load * 6.2 +
            3.7 * impact +
            1.8 * clamp(elevation, -3, 3) -
            2.8 * speed -
            4 * press,
          -12,
          18,
        ),
      };
    }
    const heading = new Euler().setFromQuaternion(chest, 'YXZ');
    const phase = clamp(0.8 * stride + (0.95 * (l.knee.z - r.knee.z)) / leg, -1, 1);
    const ahead = clamp((l.lift - r.lift) * 1.7, -1, 1);
    const stepping = MathUtils.smoothstep(Math.abs(l.lift - r.lift), 0.035, 0.24);
    const pivot = clamp(heading.y * 57.296, -38, 38);
    const cop = sum > 1e-6 ? (l.ankle.x * contacts[0] + r.ankle.x * contacts[1]) / sum : pelvis.x;
    const drive = {
      contacts,
      center: cop,
      weight: sum > 0 ? clamp(sum * (1 + 0.64 * impact), 0.08, 2.75) : 0,
      load,
      press,
      impact,
      plant,
      step: stepping,
      tip: press * 15 + impact * 1.8 - 1.7 * speed + clamp(heading.x * 7, -4, 6),
      twist: -phase * 13 + (pivot * 0.53 + yawRate * 2.8) * (1 - 0.92 * stepping) + 2.4 * load,
      rock: load * 6.3 - ahead * 4 + heading.z * 2.5 + weight * 6,
      offsetZ: leg * (0.017 * speed - 0.084 * press - 0.013 * impact),
    };
    return { ...response, drive, l: shoulder('l'), r: shoulder('r') };
  });
}

/** Bake the response to normal, editable base tracks. Existing wrist spaces,
 * foot targets, other layers, and the rig's validation profile are never changed.
 * A carried prop is optional: the free hand solution can pull the shoulder but
 * never feeds a second parent or a second offset back into a hand control. */
export function balance(sampler: PoseSampler, clip: Clip, options: BalanceOptions) {
  const p = clip.project,
    layer = activeAnimationLayer(p);
  const { strength = 1, carry } = options;
  if (!Number.isFinite(strength) || strength <= 0 || strength > 2)
    throw Error('Use strength above 0 and at most 2.');
  if (
    p.editing !== 'body' ||
    p.bodyBase?.enabled ||
    (layer && (layer.kind !== 'base' || layer.static)) ||
    p.layers?.some((l) => l.kind !== 'base' && l.enabled && l.weight > 0)
  )
    throw Error('Balance needs a full-body base animation. Bake active layers first.');
  if (p.loop?.enabled && (p.loop.start !== 0 || p.loop.end !== p.end))
    throw Error('For a periodic solve use a full-clip loop.');
  if (p.end < 2) throw Error('Balance needs at least three frames.');
  const periodic = !!p.loop?.enabled;
  const tracks: ControlId[] = [...driven];
  const hipsFree = Array.from(
    { length: p.end + 1 },
    (_, f) => limbMode(p, 'leg_l', f) === 'ik' && limbMode(p, 'leg_r', f) === 'ik',
  ).every(Boolean);
  if (hipsFree) tracks.push('hips');
  const freeArms = sides.filter((s) =>
    Array.from(
      { length: p.end + 1 },
      (_, f) => limbMode(p, s === 'l' ? 'arm_l' : 'arm_r', f) === 'fk',
    ).every(Boolean),
  );
  for (const s of freeArms) tracks.push(s === 'l' ? 'upperarm_l' : 'upperarm_r');
  const schedule = options.support;
  if (schedule !== undefined) {
    if (!hipsFree) throw Error('Support keys need both leg IK chains for the entire clip.');
    if (
      !Array.isArray(schedule) ||
      schedule.length < 2 ||
      schedule.some(
        (a, i) =>
          !a ||
          typeof a !== 'object' ||
          Object.keys(a).some((k) => !['frame', 'left', 'right'].includes(k)) ||
          !Number.isInteger(a.frame) ||
          a.frame < 0 ||
          a.frame > p.end ||
          (i > 0 && a.frame <= schedule[i - 1].frame) ||
          ![a.left, a.right].every((v) => Number.isFinite(v) && v >= 0 && v <= 1),
      ) ||
      schedule[0].frame !== 0 ||
      schedule.at(-1)!.frame !== p.end
    )
      throw Error(
        'Use ascending support keys from frame zero to the end, with left and right weights in [0,1].',
      );
    if (
      periodic &&
      (schedule[0].left !== schedule.at(-1)!.left || schedule[0].right !== schedule.at(-1)!.right)
    )
      throw Error('Loop support must match on both ends.');
  }
  const run = options.gait === 'run';
  if (options.gait !== undefined && (!run || !hipsFree || !schedule))
    throw Error('Running needs gait "run", both legs in IK and explicit support keys.');
  const authoredHips = options.runHips === 'authored';
  if (options.runHips !== undefined && (!run || !authoredHips))
    throw Error('Use runHips "authored" only with gait "run".');
  const soles = soleVertices(options.soles, run);
  if (run) tracks.push('foot_l', 'foot_r', 'knee_l', 'knee_r');
  if (carry !== undefined) {
    if (
      !carry ||
      typeof carry !== 'object' ||
      Object.keys(carry).some((k) => k !== 'control' && k !== 'side') ||
      !sides.includes(carry.side) ||
      typeof carry.control !== 'string' ||
      !isProp(carry.control)
    )
      throw Error('Expected carry with a prop control and side l or r.');
    const id = requireControl(p, carry.control);
    for (let i = 0; i <= p.end; i++) {
      if (
        controlParent(p, ('hand_' + carry.side) as ControlId, i) !== id ||
        limbMode(p, carry.side === 'l' ? 'arm_l' : 'arm_r', i) !== 'ik'
      )
        throw Error(
          'Carry requires the selected IK hand to be a child of the prop throughout the clip.',
        );
    }
    tracks.push(id);
  }
  const frames = new Set([0, p.end]);
  const interval = run ? 1 : Math.max(1, Math.round(p.fps / (hipsFree ? 30 : 15)));
  for (let f = interval; f < p.end; f += interval) frames.add(f);
  for (const id of tracks) {
    const track = p.tracks[id];
    if (
      track.following?.length ||
      track.spaces?.length ||
      track.additive ||
      track.basis ||
      track.layerReference
    )
      throw Error('Balance needs unparented, unlinked driven tracks: ' + id);
    for (const f of trackFrames(track)) {
      if (f > p.end) continue;
      if (!Number.isInteger(f))
        throw Error('Bake subframe keys on ' + id + ' to display frames first.');
      frames.add(f);
    }
  }
  const times = [...frames].sort((a, b) => a - b);
  // Sample before writing any keys, including sub-passes for a carried prop.
  let obs = Array.from({ length: p.end + 1 }, (_, f) => measure(sampler, clip, f));
  let rows = periodic ? obs.slice(0, -1) : obs;
  const drive = () =>
    forces(rows, p.fps, periodic, schedule, obs[p.end].global.clone().sub(obs[0].global));
  let motion = drive();
  const windowBySide = sides.map((_, k) =>
    swings(
      motion.map((v) => v.drive.contacts[k]),
      periodic,
    ),
  );
  if (run) {
    if (windowBySide.some((events) => !events.some(Boolean)) || rows[0].width < 0.001)
      throw Error('Each leg needs a swing bounded by two pressure events and distinct hips.');
    // All target positions are measured before any keys are changed.
    // Re-key the original samples at contact so interpolation leading into
    // the next step cannot pull the sole away from its pressure point.
    const patches: { id: ControlId; f: number; patch: KeyPatch }[] = [];
    sides.forEach((side, k) => {
      const id = side === 'l' ? 'foot_l' : 'foot_r';
      const stance = stances(
        motion.map((v) => v.drive.contacts[k]),
        periodic,
      );
      for (const f of times) {
        const i = f % rows.length;
        const a = rows[i],
          swing = windowBySide[k][i];
        const original = sample(p.tracks[id], f);
        const at = new Vector3(...original.p);
        const prev = rows[i === 0 ? (periodic ? rows.length - 1 : 0) : i - 1][side].knee;
        const next = rows[i === rows.length - 1 ? (periodic ? 0 : i) : i + 1][side].knee;
        const roll = ankleRoll(
          a[side].boot,
          stance[i],
          swing?.phase,
          k === 0 ? 1 : -1,
          ((next.x - prev.x) * p.fps) / (2 * a.width),
          strength,
          soles?.[k],
        );
        if (roll) at.add(roll.shift);
        if (swing) {
          const { from, to, phase } = swing;
          at.x += sweep(
            a[side],
            rows[from][side].ankle.x,
            rows[to][side].ankle.x,
            phase,
            a.width,
            k === 0 ? 1 : -1,
            a.mass.x - a.pelvis.x,
            strength,
          );
        }
        const patch: KeyPatch = { p: at.toArray() };
        if (roll)
          patch.q = roll.delta
            .multiply(new Quaternion(...original.q))
            .normalize()
            .toArray();
        patches.push({ id, f, patch });
      }
    });
    for (const { id, f, patch } of patches) keyControl(p, id, f, patch, 'bezier');
    obs = obs.map((_, f) => measure(sampler, clip, f));
    rows = periodic ? obs.slice(0, -1) : obs;
    motion = drive();
  }
  function respond(fn: (v: (typeof motion)[number]) => number, frequency: number, damping: number) {
    const a = jointResponse(motion.map(fn), p.fps, frequency, damping, periodic);
    if (periodic) a.push(a[0]);
    return a;
  }
  const flex = spine.map((_, i) => ({
    pitch: respond((t) => t.pitch, 7.6 - 0.95 * i, 0.72),
    yaw: respond((t) => t.yaw, 8 - 0.86 * i, 0.8),
    bank: respond((t) => t.bank, 7.7 - 0.85 * i, 0.8),
  }));
  const shrug = sides.map((s) => ({
    forward: respond((t) => t[s].forward, 5.8, 0.75),
    up: respond((t) => t[s].lift, 4.9, 0.68),
  }));

  const frameAt = (f: number) =>
    periodic ? ((f % rows.length) + rows.length) % rows.length : clamp(f, 0, rows.length - 1);
  function motor(goals: Quaternion[], hz: number, damping: number, drag: number) {
    const response = angularResponse(goals, p.fps, hz, damping, drag, periodic);
    if (periodic) response.push(response[0].clone());
    return response;
  }
  const lead = Math.round(p.fps * 0.068);
  const balancePoint = supportedPath(
    motion.map((v) => v.drive.center),
    motion.map((v) => v.drive.weight),
    p.fps,
    rows[0].leg * 1.18,
    periodic,
  );
  const sideDrift = respond((t) => t.drive.load * rows[0].leg * (run ? 0 : 0.036), 5.2, 0.84);
  const compression = respond(
    (t) => clamp(-t.drive.impact * 0.009 - t.drive.press * 0.045, -0.03, 0.009),
    5.3,
    0.72,
  );
  const forward = respond((t) => t.drive.offsetZ, 4.6, 0.74);
  const hipAngles = motor(
    rows.map((v, i) => {
      const h = motion[frameAt(i + lead)].drive;
      const target = rotation(h.tip * strength, h.twist * strength, h.rock * strength);
      return target.multiply(v.hips);
    }),
    5.35,
    0.71,
    0.9,
  );
  const hipDelta = obs.map((a, i) =>
    hipsFree && !authoredHips
      ? hipAngles[i].clone().multiply(a.hips.clone().invert())
      : new Quaternion(),
  );
  const lower = obs.map((a, i) => {
    const j = frameAt(i);
    const target = balancePoint[j] - 0.65 * (a.mass.x - a.pelvis.x);
    const shift = clamp(0.77 * (target - a.pelvis.x) + sideDrift[i], -0.125 * a.leg, 0.125 * a.leg);
    // A captured run already includes its own pressure response. Preserve
    // that path unless a planted leg actually needs a reach correction.
    const offset = authoredHips
      ? new Vector3()
      : new Vector3(shift, compression[i], forward[i]).multiplyScalar(strength);
    // Never stretch a segment. Project the pelvis onto the intersection
    // of the two reach balls using the rotated femoral sockets.
    const sockets = sides.map((s) =>
      a[s].thigh.clone().sub(a.pelvis).applyQuaternion(hipDelta[i]).add(a.pelvis).sub(a[s].ankle),
    );
    for (let pass = 0; pass < 6; pass++)
      sides.forEach((s, k) => {
        const v = sockets[k].clone().add(offset);
        const room = a[s].span * 0.992;
        if (v.length() > room) offset.addScaledVector(v, room / v.length() - 1);
      });
    return offset.applyQuaternion(a.parent.clone().invert());
  });
  // Progressive angular inertia. The hips lead the change in direction,
  // each link carries the preceding link's torque. The final head correction
  // keeps the authored gaze almost stationary during fast counter-rotation.
  const trunk = spine.map((id, k) => {
    const share = [0.13, 0.33, 0.6, 0.84, 1][k],
      j = flex[k];
    const drive = rows.map((v, i) => {
      const body = fraction(hipDelta[i], 1 - 0.88 * share);
      const w = share * strength;
      const target = body.multiply(rotation(w * j.pitch[i], w * j.yaw[i], w * j.bank[i]));
      return target.multiply(v.rotations.get(id)!);
    });
    const response = motor(drive, 10.5 - 1.3 * k, 0.7, 0.48);
    return obs.map((v, i) => response[i].clone().multiply(v.rotations.get(id)!.clone().invert()));
  });
  const arms = sides.map((s, k) => {
    const id = s === 'l' ? 'shoulder_l' : 'shoulder_r';
    const drive = rows.map((a, i) => {
      const sign = strength * (k === 0 ? 1 : -1);
      const swing = rotation(0, -sign * shrug[k].forward[i], sign * shrug[k].up[i]);
      return trunk[4][i]
        .clone()
        .multiply(relative(a.chest.clone().invert(), swing))
        .multiply(a.rotations.get(id)!);
    });
    const settled = motor(drive, 5.2, 0.66, 0.55);
    const shoulders = obs.map((v, i) =>
      settled[i].clone().multiply(v.rotations.get(id)!.clone().invert()),
    );
    const arm = s === 'l' ? 'upperarm_l' : 'upperarm_r';
    const swing = motor(
      rows.map((a, i) => shoulders[i].clone().multiply(a.rotations.get(arm)!)),
      6.4,
      0.65,
      0.52,
    );
    return { shoulders, swing };
  });
  const edits: { id: ControlId; f: number; patch: KeyPatch }[] = [];
  for (const f of times) {
    const a = obs[f];
    function turn(id: ControlId, offset: Quaternion, translation?: Vector3) {
      const old = sample(p.tracks[id], f);
      const q = new Quaternion(...old.q)
        .multiply(relative(a.rotations.get(id)!, offset))
        .normalize();
      const patch: KeyPatch = { q: q.toArray() };
      if (translation) patch.p = new Vector3(...old.p).add(translation).toArray();
      edits.push({ id, f, patch });
    }
    let parent = hipDelta[f];
    if (hipsFree) turn('hips', parent, lower[f]);
    spine.forEach((id, i) => {
      const turnTo = trunk[i][f];
      turn(id, parent.clone().invert().multiply(turnTo));
      parent = turnTo;
    });
    const counter = parent.clone().invert();
    turn(neck[0], fraction(counter, 0.42));
    turn(neck[1], fraction(counter, 0.46));
    sides.forEach((s, i) => {
      const id = s === 'l' ? 'shoulder_l' : 'shoulder_r';
      const shoulder = arms[i].shoulders[f];
      turn(id, parent.clone().invert().multiply(shoulder));
      if (freeArms.includes(s)) {
        const arm = s === 'l' ? 'upperarm_l' : 'upperarm_r';
        const delta = shoulder
          .clone()
          .invert()
          .multiply(arms[i].swing[f])
          .multiply(a.rotations.get(arm)!.clone().invert());
        turn(arm, fraction(delta, 0.64));
      }
    });
  }
  for (const { id, f, patch } of edits) keyControl(p, id, f, patch, 'bezier');
  if (run) {
    // The chest, swing leg and hands change the mass estimate. Recheck
    // alignment before and after the knee solve, projecting each pelvis
    // change into the remaining reach without pulling on the support foot.
    const correctMass = () => {
      const patches = times.map((f) => {
        const a = measure(sampler, clip, f);
        const error = balancePoint[frameAt(f)] - a.mass.x;
        let dx = clamp(error * Math.min(1.12, strength * 1.08), -a.leg * 0.06, a.leg * 0.06);
        for (const s of sides) {
          const leg = a[s];
          const v = leg.thigh.clone().sub(leg.ankle);
          const horizontal = Math.sqrt(
            Math.max(0, (leg.span * 0.994) ** 2 - v.y * v.y - v.z * v.z),
          );
          dx = clamp(dx, Math.min(0, -horizontal - v.x), Math.max(0, horizontal - v.x));
        }
        const pos = new Vector3(...sample(p.tracks.hips, f).p).add(
          new Vector3(dx, 0, 0).applyQuaternion(a.parent.clone().invert()),
        );
        return { f, pos };
      });
      for (const { f, pos } of patches) keyControl(p, 'hips', f, { p: pos.toArray() }, 'bezier');
    };
    // Use the authored centreline on both sides of the knee solve. Leaving
    // either mass pass active would pull the hips back towards the stance foot.
    if (!authoredHips) correctMass();
    const guides = times.map((f) => {
      const a = measure(sampler, clip, f);
      const poles = sides.map((s, k) =>
        kneePole(
          a[s],
          windowBySide[k][frameAt(f)]?.phase ?? 0,
          a.width,
          k === 0 ? 1 : -1,
          a.mass.x - a.pelvis.x,
          strength,
        ),
      );
      return { f, poles };
    });
    for (const { f, poles } of guides)
      poles.forEach((pole, k) => {
        if (pole) keyControl(p, k === 0 ? 'knee_l' : 'knee_r', f, { p: pole.toArray() }, 'bezier');
      });
    if (!authoredHips) correctMass();
  }
  if (carry) {
    const prop = carry.control;
    const follow = times.map((f) => {
      const before = obs[f],
        after = measure(sampler, clip, f);
      const old = sample(p.tracks[prop], f);
      const swing = after.chest.clone().multiply(before.chest.clone().invert());
      // Keep the authored pitch and bank of the object. Transport its heading
      // and shoulder offset with the new shoulder, preserving both IK anchors.
      const change = new Euler().setFromQuaternion(swing, 'YXZ');
      const orient = new Quaternion().setFromEuler(new Euler(0, change.y, 0, 'YXZ'));
      const position = new Vector3(...old.p)
        .sub(before[carry.side].at)
        .applyQuaternion(orient)
        .add(after[carry.side].at);
      const q = orient.multiply(new Quaternion(...old.q)).normalize();
      return { f, patch: { p: position.toArray(), q: q.toArray() } };
    });
    if (run) {
      // The shoulders continue to counter-rotate. Reject part of the lateral
      // alternating load at the shared parent without touching the hand keys.
      // Follow slow direction changes, even on a curved or non-looping run.
      const lane = jointResponse(
        follow.slice(0, rows.length).map((k) => k.patch.p[0]),
        p.fps,
        0.54,
        0.89,
        periodic,
      );
      follow.forEach(({ f, patch }) => {
        patch.p[0] = MathUtils.lerp(patch.p[0], lane[frameAt(f)], clamp(strength * 0.45, 0, 0.75));
      });
    }
    for (const { f, patch } of follow) keyControl(p, prop, f, patch, 'bezier');
  }
  return { controls: tracks, frames: times, periodic };
}

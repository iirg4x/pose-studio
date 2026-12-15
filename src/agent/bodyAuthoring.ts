import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { blankProject } from '../core/assets';
import { sample, type ControlId, type Project, type V3 } from '../core/model';
import { trackFrames } from '../core/timelineKeys';
import type { MannyRig } from '../scene/rig';
import { orientation, position, type Shoes } from './contactGeometry';
import { sampleShoes } from './motionObservations';
import { keyControl } from './keys';
import { physicalSettings, sides, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { bake, type Write } from './worldTracks';

const { degToRad } = MathUtils;
const turn = (x: number, y = 0, z = 0) =>
  new Quaternion().setFromEuler(new Euler(degToRad(x), degToRad(y), degToRad(z), 'YXZ'));
const rest = (rig: MannyRig, name: string) => rig.rest.get(name)!.world;
const bind = (rig: MannyRig, name: string) => position(rest(rig, name));
const bindRotation = (rig: MannyRig, name: string) => orientation(rest(rig, name));

/** A generative take is allowed only on a fresh body's undriven bind tracks. */
export function initializeBody(sampler: PoseSampler, clip: Clip) {
  const p = clip.project;
  const blank = blankProject(sampler.rig.restControls);
  if (
    p.editing !== 'body' ||
    p.loop?.enabled ||
    p.layers?.length ||
    p.motionRig ||
    p.bodyBase?.enabled ||
    p.mirrorLinks ||
    p.referencePose ||
    p.ikReference ||
    p.physicalModel?.contacts !== undefined
  )
    throw Error(
      'Create a fresh body clip for locomotion. Keep existing work on its original take.',
    );
  const cfg = physicalSettings(sampler, clip, p.physicalModel ?? {});
  if (cfg.groundVelocity.some((x) => x !== 0))
    throw Error('Build these steps on a stationary floor. Use path for a moving platform.');
  if (p.fps < 12) throw Error('Use at least 12 fps for generated locomotion.');
  for (const [name, track] of Object.entries(p.tracks)) {
    if (!track || name === 'camera' || name.startsWith('prop:')) continue;
    const id = name as ControlId,
      initial = blank.tracks[id];
    if (
      !initial ||
      track.spaces.length ||
      track.following?.length ||
      track.basis ||
      trackFrames(track).some((t) => t !== 0) ||
      (track.curves && Object.keys(track.curves).length) ||
      JSON.stringify(sample(track, 0)) !== JSON.stringify(sample(initial, 0))
    )
      throw Error('Use a fresh clip. Preserving existing keys on ' + name + '.');
  }
  for (const events of Object.values(p.limbModes?.body ?? {})) {
    if (events.length !== 1 || events[0].mode !== 'fk')
      throw Error('Keep existing limb switches. Use a fresh clip.');
  }
  const shoes = sampleShoes(sampler, clip, cfg);
  for (const id of ['leg_l', 'leg_r'] as const) p.limbModes!.body![id] = [{ frame: 0, mode: 'ik' }];
  return { cfg, shoes };
}

export interface SoleGoal {
  /** Nominal flat shoe-center coordinate. */
  mark: Vector3;
  lift: number;
  pitch: number;
  yaw: number;
  roll?: boolean;
  swingHeight?: number;
  /** Toe hinge relative to the shoe, and an optional world-space swing target. */
  toePitch?: number;
  swingAnkle?: Vector3;
  /** Rotation of a free shoe relative to the route, in degrees. */
  swingYaw?: number;
  bank?: number;
  /** Change in the knee pole's lateral offset in the route frame. */
  kneeOffset?: number;
}
export interface Staging {
  rootYaw?: number;
  kneeOut?: number;
  hipPitch?: number;
  collarSwing?: number;
  vertebrae?: V3[];
  curl?: number;
  spread?: Record<Side, number>;
  armPlane?: Record<Side, number>;
  gaze?: V3;
  wrist?: Record<Side, number>;
  root: Vector3;
  pelvis: Vector3;
  lean: number;
  yaw: number;
  bank: number;
  hipYaw: number;
  hipBank: number;
  swing: Record<Side, number>;
  bend: Record<Side, number>;
  grip: number;
  handGrip?: Record<Side, number>;
  carry?: { side: Side; dropDeg: number; grip: number[] };
  feet: Record<Side, SoleGoal>;
}
export const footprint = (s: Side, floor: number, width = 0.105, z = 0.072) =>
  new Vector3(s === 'l' ? width : -width, floor, z);
export const flat = (mark: Vector3): SoleGoal => ({ mark, lift: 0, pitch: 0, yaw: 0 });

function armSwing(
  rig: MannyRig,
  s: Side,
  swing: number,
  bend: number,
  carryPlane = false,
  spread?: number,
  armPlane = 0,
) {
  const upper = bind(rig, 'upperarm_' + s),
    mid = bind(rig, 'lowerarm_' + s),
    hand = bind(rig, 'hand_' + s);
  const u = mid.clone().sub(upper).normalize(),
    v = hand.clone().sub(mid).normalize();
  const n = u.clone().cross(v).normalize();
  const sign = s === 'l' ? 1 : -1;
  const aimed = new Vector3(
    sign * (spread === undefined ? 0.13 : Math.tan(degToRad(spread))),
    -Math.cos(degToRad(swing)),
    Math.sin(degToRad(swing)),
  ).normalize();
  const r = new Quaternion().setFromUnitVectors(u, aimed);
  const transported = n.clone().applyQuaternion(r);
  const normal = aimed
    .clone()
    .cross(
      carryPlane
        ? new Vector3(sign * 0.045, Math.sin(degToRad(swing)), Math.cos(degToRad(swing)))
        : new Vector3(sign * 0.02, 0, 1),
    )
    .normalize()
    .applyAxisAngle(aimed, sign * degToRad(armPlane));
  const angle = Math.atan2(aimed.dot(transported.clone().cross(normal)), transported.dot(normal));
  r.premultiply(new Quaternion().setFromAxisAngle(aimed, angle));
  const flex = new Quaternion().setFromAxisAngle(n, degToRad(bend) - u.angleTo(v));
  return { upper: r, lower: flex };
}

export function swingSole(rig: MannyRig, shoes: Shoes, side: Side, goal: SoleGoal) {
  const shoe = shoes[side];
  const { ankle, q, hinge } = shoePose(rig, shoes, side, goal);
  const toe = bind(rig, 'ball_' + side).sub(shoe.ankle);
  const toeQ = bindRotation(rig, 'ball_' + side);
  const tilt = q.multiply(shoe.rest.clone().invert());
  return shoe.points.map((p) => {
    const offset = p.offset.clone().applyQuaternion(p.toe ? toeQ : shoe.rest);
    if (p.toe) offset.applyQuaternion(hinge).add(toe);
    if (p.blend) offset.lerp(p.blend.foot.clone().applyQuaternion(shoe.rest), p.blend.footWeight);
    return offset.applyQuaternion(tilt).add(ankle);
  });
}

export function shoePose(rig: MannyRig, shoes: Shoes, side: Side, goal: SoleGoal) {
  const shoe = shoes[side];
  const yaw = turn(0, goal.yaw + (goal.swingYaw ?? 0));
  const tilt = yaw.clone();
  if (goal.bank) {
    const forward = new Vector3(-shoe.right.z, 0, shoe.right.x);
    tilt.multiply(new Quaternion().setFromAxisAngle(forward, degToRad(goal.bank)));
  }
  tilt.multiply(new Quaternion().setFromAxisAngle(shoe.right, degToRad(goal.pitch)));
  const q = tilt.clone().multiply(shoe.rest);
  const toe = bind(rig, 'ball_' + side).sub(shoe.ankle);
  const hinge = new Quaternion().setFromAxisAngle(shoe.right, degToRad(goal.toePitch ?? 0));
  if (goal.swingAnkle) return { ankle: goal.swingAnkle.clone(), q, hinge };
  const ankle = goal.mark
    .clone()
    .sub(shoe.sole.clone().applyQuaternion(shoe.rest).applyQuaternion(yaw));
  if (goal.roll) {
    const pivot = (goal.pitch > 0 ? shoe.toe : shoe.heel).clone().applyQuaternion(shoe.rest);
    ankle.add(pivot.clone().applyQuaternion(yaw));
    if (goal.pitch > 0 && goal.toePitch) pivot.sub(toe).applyQuaternion(hinge).add(toe);
    ankle.sub(pivot.applyQuaternion(tilt));
  }
  const toeQ = bindRotation(rig, 'ball_' + side);
  let bottom = Infinity;
  for (const pt of shoe.points) {
    const offset = pt.offset.clone().applyQuaternion(pt.toe ? toeQ : shoe.rest);
    if (pt.toe) offset.applyQuaternion(hinge).add(toe);
    if (pt.blend)
      offset.lerp(pt.blend.foot.clone().applyQuaternion(shoe.rest), pt.blend.footWeight);
    bottom = Math.min(bottom, offset.applyQuaternion(tilt).y);
  }
  ankle.y = goal.mark.y + goal.lift + (goal.swingHeight ?? -bottom);
  return { ankle, q, hinge };
}

/** Convert world-oriented directions to local bind offsets. The output is
 * ordinary Pose Studio FK, grip, pelvis, root, IK and pole curves. */
export function blockBody(sampler: PoseSampler, clip: Clip, shoes: Shoes, poses: Staging[]) {
  const rig = sampler.rig;
  const edit: Write[] = [];
  const rootQ = bindRotation(rig, 'root').invert(),
    hip = bind(rig, 'pelvis');
  const ids = ['spine_01', 'spine_02', 'chest', 'spine_04', 'spine_05'] as const;
  const spine = ['spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05'];
  poses.forEach((row, frame) => {
    const add = (id: ControlId, q: Quaternion, name: string = id, p?: V3) => {
      const bindQ = bindRotation(rig, name);
      const delta = bindQ.clone().invert().multiply(q).multiply(bindQ).normalize();
      edit.push({ id, frame, patch: { q: delta.toArray(), ...(p ? { p } : {}) } });
    };
    const heading = turn(0, row.rootYaw ?? 0),
      local = heading.clone().invert();
    edit.push({
      id: 'root',
      frame,
      patch: {
        p: row.root.toArray(),
        ...(row.rootYaw === undefined ? {} : { q: heading.toArray() }),
      },
    });
    const shift = row.pelvis
      .clone()
      .sub(row.root)
      .applyQuaternion(local)
      .sub(hip)
      .applyQuaternion(rootQ);
    add(
      'hips',
      turn(row.hipPitch ?? row.lean * 0.18, row.hipYaw, row.hipBank),
      'pelvis',
      shift.toArray(),
    );
    ids.forEach((id, i) => {
      const share = [0.12, 0.2, 0.24, 0.25, 0.19][i];
      add(
        id,
        row.vertebrae
          ? turn(...row.vertebrae[i])
          : turn(
              row.lean * 0.82 * share,
              (row.yaw - row.hipYaw) * share,
              (row.bank - row.hipBank) * share,
            ),
        spine[i],
      );
    });
    for (const [name, w] of [
      ['neck_01', 0.32],
      ['neck_02', 0.27],
      ['head', 0.29],
    ] as const)
      add(
        name,
        row.gaze
          ? turn(w * row.gaze[0], w * row.gaze[1], w * row.gaze[2])
          : turn(-w * row.lean, -w * row.yaw, -w * row.bank),
      );
    for (const side of sides) {
      const left = side === 'l',
        sign = left ? 1 : -1,
        goal = row.feet[side];
      const { ankle, q, hinge } = shoePose(rig, shoes, side, goal);
      if (goal.toePitch !== undefined) add(left ? 'toe_l' : 'toe_r', hinge, 'ball_' + side);
      const raw = ankle.clone().sub(row.root).applyQuaternion(local);
      edit.push({
        id: left ? 'foot_l' : 'foot_r',
        frame,
        patch: { p: raw.toArray(), q: q.premultiply(local).toArray() },
      });
      const pole = row.pelvis
        .clone()
        .lerp(ankle, 0.5)
        .add(
          new Vector3(
            sign * ((row.kneeOut ?? 0.086) + (goal.kneeOffset ?? 0)),
            0,
            0.57,
          ).applyQuaternion(turn(0, goal.yaw)),
        )
        .sub(row.root)
        .applyQuaternion(local);
      edit.push({ id: left ? 'knee_l' : 'knee_r', frame, patch: { p: pole.toArray() } });
      const swing = row.swing[side];
      const arm = armSwing(
        rig,
        side,
        swing + row.lean,
        row.bend[side],
        !!row.vertebrae,
        row.spread?.[side],
        row.armPlane?.[side],
      );
      add(
        left ? 'shoulder_l' : 'shoulder_r',
        turn(
          0,
          -sign * swing * (row.collarSwing ?? 0.11),
          sign *
            (Math.max(0, swing - 15) * 0.1 - (row.carry?.side === side ? row.carry.dropDeg : 0)),
        ),
        'clavicle_' + side,
      );
      add(left ? 'upperarm_l' : 'upperarm_r', arm.upper);
      add(left ? 'forearm_l' : 'forearm_r', arm.lower, 'lowerarm_' + side);
      add(
        left ? 'wrist_l' : 'wrist_r',
        turn(row.wrist?.[side] ?? -0.07 * swing, 0, sign * 3),
        'hand_' + side,
      );
      edit.push({
        id: left ? 'hand_l' : 'hand_r',
        frame,
        patch: {
          grip:
            row.carry?.side === side
              ? row.carry.grip
              : [0.3, 0.48, 0.62, 0.73, 0.8].map((x) => x * (row.handGrip?.[side] ?? row.grip)),
        },
      });
    }
  });
  const fingers = edit.filter((e) => e.patch.grip);
  const controls = bake(
    clip.project,
    edit.filter((e) => !e.patch.grip),
  );
  for (const e of fingers) keyControl(clip.project, e.id, e.frame, e.patch, 'bezier');
  return [...new Set([...controls, ...fingers.map((e) => e.id)])];
}

export function setContacts(
  p: Project,
  contacts: NonNullable<Project['physicalModel']>['contacts'],
) {
  p.physicalModel = { ...p.physicalModel, contacts };
}

import { Matrix3, Matrix4, MathUtils, Quaternion, Vector3 } from 'three';
import { boneFollowing } from '../core/boneFollowing';
import { liveMirrorLinks } from '../core/liveMirror';
import { controlEnabled, controlParent, evaluate, limbMode, matrix } from '../core/model';
import type { ControlId, Pose, Project } from '../core/model';
import type { MannyRig } from './rig';

type Poses = Partial<Record<ControlId, Pose>>;
type Joint = { id: ControlId; p: Vector3; q: Quaternion; pose: Pose };
type Frame = { p: Vector3; q: Quaternion };
export interface MannyFollow {
  /** World transform of the dragged marker in, evaluated channels (including the driver) out. */
  solve(target: Matrix4, strength?: number): Poses;
}

export const isMannyDriver = (id: ControlId) =>
  id === 'hips' || /^(hand|wrist|foot|ankle)_[lr]$/.test(id);

const structural = (id: string) =>
  /^(root|hips|chest|spine_0[1245]|neck_01|(shoulder|upperarm|forearm|wrist|hand|elbow|thigh|shin|ankle|foot|knee|heel|ball)_[lr])$/.test(
    id,
  );

export function canFollowManny(project: Project, frame: number) {
  return (
    project.editing === 'body' &&
    !liveMirrorLinks(project).some((link) => structural(link.target)) &&
    !Object.keys(boneFollowing(project, frame)).some(structural)
  );
}

const sides = ['l', 'r'] as const;
const spine = ['spine_01', 'spine_02', 'chest', 'spine_04', 'spine_05'] as const;
const weights = [0.15, 0.2, 0.27, 0.23, 0.15];
const rotate = (v: Vector3, weight = 1) =>
  new Quaternion().setFromAxisAngle(v.clone().normalize(), v.length() * weight);
const between = (a: Vector3, b: Vector3) =>
  new Quaternion().setFromUnitVectors(a.clone().normalize(), b.clone().normalize());
const moved = (joint: Joint, parent: Frame, child: Joint) =>
  child.p.clone().sub(joint.p).applyQuaternion(parent.q).add(parent.p);

// Frame rotations are *changes* in root space. Remove inherited motion, then
// conjugate into the authored bone axes. No child translations or scales change.
function turn(out: Poses, joint: Joint, parent: Quaternion, next: Quaternion) {
  const delta = joint.q
    .clone()
    .invert()
    .multiply(parent.clone().invert())
    .multiply(next)
    .multiply(joint.q);
  const q = new Quaternion(...joint.pose.q).multiply(delta).normalize();
  out[joint.id] = { ...joint.pose, q: q.toArray() };
}

function segment(a: Joint, b: Joint, c: Joint) {
  const upper = a.p.distanceTo(b.p),
    lower = b.p.distanceTo(c.p);
  return { a, b, c, upper, lower, length: upper + lower };
}

type Segment = ReturnType<typeof segment>;

// Transport the incoming bend plane as the effector changes direction. Using
// the previous sample here would accumulate roll and make undo paths disagree.
function bendDirection(chain: Segment, direction: Vector3, arm: boolean, side: number) {
  const { a, b, c } = chain;
  const axis = c.p.clone().sub(a.p).normalize();
  const bend = b.p.clone().sub(a.p).projectOnPlane(axis);
  if (bend.lengthSq() < 1e-10)
    bend.set(side * 0.2, arm ? -1 : 0, arm ? -1 : 1).projectOnPlane(axis);
  if (bend.lengthSq() < 1e-10) bend.set(side, 0, 0).projectOnPlane(axis);
  return bend.normalize().applyQuaternion(between(axis, direction));
}

// Constrain the handle as well as the bones. Reserve the same tiny margin
// as MannyRig.solve, and avoid folding a limb back onto itself. Keep an
// already tighter authored fold usable instead of snapping it open.
function reachable(chain: Segment, joint: Vector3, goal: Vector3) {
  const direction = goal.clone().sub(joint);
  const distance = direction.length();
  if (distance < 1e-8) direction.subVectors(chain.c.p, chain.a.p);
  const folded = Math.min(chain.length * 0.24, chain.a.p.distanceTo(chain.c.p));
  const minimum = Math.max(folded, Math.abs(chain.upper - chain.lower) + 0.00011);
  return direction.setLength(MathUtils.clamp(distance, minimum, chain.length - 0.00011)).add(joint);
}

// The FK path uses the same circle of valid elbow/knee positions as MannyRig's
// two-bone IK. It writes three local rotations, leaving the user's FK mode intact.
function articulate(chain: Segment, parent: Frame, target: Vector3, arm: boolean, side: number) {
  const { a, b, c, upper, lower, length } = chain;
  const axis = target.clone().sub(parent.p);
  const d = MathUtils.clamp(axis.length(), Math.abs(upper - lower) + 1e-5, length - 1e-7);
  if (axis.lengthSq() < 1e-12) axis.subVectors(c.p, a.p);
  axis.normalize();
  const bend = bendDirection(chain, axis, arm, side);
  if (arm) {
    // A folding arm carried across the ribcage needs its elbow outside the
    // chest. Steer within the bend plane, never by lengthening the forearm.
    const across = MathUtils.smoothstep(((c.p.x - target.x) * side) / length, 0.12, 0.85);
    const hint = new Vector3(side, -0.9, -0.1).projectOnPlane(axis).normalize();
    bend.addScaledVector(hint, 0.96 * across).normalize();
  }
  const along = (upper * upper - lower * lower + d * d) / (2 * d);
  const mid = axis
    .clone()
    .multiplyScalar(along)
    .addScaledVector(bend, Math.sqrt(Math.max(0, upper * upper - along * along)));
  const distal = axis.multiplyScalar(d).sub(mid);
  const first = between(b.p.clone().sub(a.p).applyQuaternion(parent.q), mid).multiply(parent.q);
  const second = between(c.p.clone().sub(b.p).applyQuaternion(first), distal).multiply(first);
  return { first, second, bend, mid: mid.add(parent.p) };
}

/**
 * Capture once on pointer down, after applying the native full body rig. All
 * samples are solved from this snapshot, even if the viewport has since been
 * reposed. Lengths, joint axes, bend planes and the support feet come from the
 * actual skeleton. We never need a second skinned mesh or an FK/IK mode switch.
 */
export function captureMannyFollow(
  rig: MannyRig,
  project: Project,
  frame: number,
  drafts: Poses,
  id: ControlId,
): MannyFollow | undefined {
  if (
    !isMannyDriver(id) ||
    rig.floating ||
    !controlEnabled(project, id, frame) ||
    !canFollowManny(project, frame)
  )
    return;
  const values = evaluate(project, frame, drafts);
  const root = matrix(values.root),
    inverse = root.clone().invert();
  const joint = (id: ControlId): Joint => {
    const local = inverse.clone().multiply(rig.bodyBone(id).matrixWorld);
    return {
      id,
      pose: values[id],
      p: new Vector3().setFromMatrixPosition(local),
      q: new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(local)).normalize(),
    };
  };
  const hip = joint('hips'),
    back = spine.map(joint),
    neck = joint('neck_01');
  const hipSpace = new Matrix3()
    .setFromMatrix4(inverse.clone().multiply(rig.bodyBone('hips').parent!.matrixWorld))
    .invert();
  const limbs = sides.map((side) => ({
    sign: side === 'l' ? 1 : -1,
    clavicle: joint(`shoulder_${side}`),
    arm: segment(joint(`upperarm_${side}`), joint(`forearm_${side}`), joint(`wrist_${side}`)),
    leg: segment(joint(`thigh_${side}`), joint(`shin_${side}`), joint(`ankle_${side}`)),
    armIK: limbMode(project, `arm_${side}`, frame) === 'ik',
    legIK: limbMode(project, `leg_${side}`, frame) === 'ik',
    hand: `hand_${side}` as const,
    foot: `foot_${side}` as const,
    elbow: `elbow_${side}` as const,
    free: controlParent(project, `hand_${side}`, frame) === 'world',
  }));
  if (limbs.some(({ leg, arm }) => Math.min(leg.upper, leg.lower, arm.upper, arm.lower) < 1e-5))
    return;
  const index = id.endsWith('_l') ? 0 : 1,
    active = limbs[index],
    other = limbs[1 - index];
  const hand = /^(hand|wrist)_/.test(id),
    foot = /^(foot|ankle)_/.test(id);
  const { sign } = active;
  const start = hand ? active.arm.c.p : foot ? active.leg.c.p : hip.p;
  const ik = (hand && active.armIK) || (foot && active.legIK);
  const origin = ik ? new Vector3(...values[id].p).applyMatrix4(inverse) : start;
  const scale = active.leg.length,
    reach = active.arm.length;
  const toWorld = (point: Vector3) => point.clone().applyMatrix4(root).toArray();
  return {
    solve(target, strength = 1) {
      const out: Poses = {};
      const delta = new Vector3().setFromMatrixPosition(target).applyMatrix4(inverse).sub(origin);
      if (!Number.isFinite(delta.lengthSq() + strength)) return out;
      if (foot) {
        // A lifted foot can return to the support plane. Keep a foot already
        // below its partner where it was instead of snapping it upward.
        delta.y = Math.max(delta.y, Math.min(0, other.leg.c.p.y - start.y));
        delta.clampLength(0, 1.12 * scale);
      }
      if (delta.lengthSq() < 1e-14) return out;
      const goal = start.clone().add(delta);
      const amount = MathUtils.clamp(strength, 0, 1);
      const d = delta
        .clone()
        .divideScalar(hand ? reach : scale)
        .clampLength(0, 1.8);
      const { x, y, z } = d;
      const drop = Math.max(0, -y);
      const shift = new Vector3(),
        tilt = new Vector3(),
        lean = new Vector3(),
        shrug = new Vector3();
      if (hand) {
        // Vertical lift recruits the clavicle, cross-body/forward reaches
        // turn the rib cage. Counterpose the pelvis under the moving mass.
        const yaw = 0.38 * x - sign * (0.39 * z + 0.08 * y);
        tilt.set(0.045 * z, 0.21 * yaw, 0.045 * x);
        lean.set(0.24 * z + 0.14 * drop, 0.79 * yaw, -0.24 * x - 0.09 * sign * y);
        shrug.set(0, 0.08 * x - 0.27 * sign * z, 0.34 * sign * y);
        shift.set(-0.026 * x, -0.022 * d.length() - 0.11 * drop, -0.02 * z).multiplyScalar(scale);
      } else if (foot) {
        // Recenter over the opposite ankle as the moving foot lifts. On
        // the floor the support region expands with the new stance instead.
        const lift = MathUtils.smoothstep(y, 0, 0.18);
        const stance = other.leg.c.p.clone().sub(hip.p);
        shift
          .copy(delta)
          .multiplyScalar(0.45 * (1 - lift))
          .addScaledVector(stance, 0.88 * lift);
        shift.y = -scale * (0.055 * lift + 0.045 * Math.hypot(x, z));
        tilt.set(0, -sign * 0.5 * z, sign * 0.12 * lift);
        lean.set(-0.21 * z, sign * 0.78 * z, -sign * 0.07 * lift + 0.18 * x);
      } else {
        shift.copy(delta);
        tilt.set(0.21 * drop, 0, 0.16 * x);
        lean.set(0.62 * drop - 0.52 * z, 0, 0.55 * x);
      }
      if (id !== 'hips') shift.multiplyScalar(amount);
      shift.clampLength(0, scale * 0.63);
      tilt.multiplyScalar(amount).clampLength(0, 0.2);
      lean.multiplyScalar(amount).clampLength(0, 0.62);
      shrug.multiplyScalar(amount).clampLength(0, 0.56);
      const pelvis = { p: hip.p.clone(), q: rotate(tilt) };
      const support = () => {
        // Intersect both reachable leg spheres at the proposed horizontal
        // pelvis position. Lowering the pelvis keeps the planted feet fixed
        // without stretching either leg when the knees start nearly straight.
        pelvis.p.copy(hip.p).add(shift);
        for (const limb of limbs) {
          const { leg } = limb;
          const thigh = moved(hip, pelvis, leg.a);
          const ankle = foot && limb === active ? goal : leg.c.p;
          const limit = leg.length - (limb.legIK ? 0.00011 : 1e-6);
          const horizontalSq = (ankle.x - thigh.x) ** 2 + (ankle.z - thigh.z) ** 2;
          const top = ankle.y + Math.sqrt(Math.max(0, limit * limit - horizontalSq));
          pelvis.p.y -= Math.max(0, thigh.y - top);
        }
        pelvis.p.y = Math.max(pelvis.p.y, hip.p.y - scale * 0.54);
      };
      function torso(write = false) {
        let parent = hip,
          pose = pelvis;
        const pivot = new Vector3();
        for (const [i, bone] of back.entries()) {
          const p = moved(parent, pose, bone);
          const q = rotate(lean, weights[i]).multiply(pose.q);
          pivot.addScaledVector(p, weights[i]);
          if (write) turn(out, bone, pose.q, q);
          parent = bone;
          pose = { p, q };
        }
        return { top: parent, pose, pivot };
      }
      function shoulder(limb: typeof active, body: ReturnType<typeof torso>, write = false) {
        const { clavicle, arm } = limb;
        const p = moved(body.top, body.pose, clavicle);
        const q = limb === active && hand ? rotate(shrug).multiply(body.pose.q) : body.pose.q;
        if (write && limb === active && hand) turn(out, clavicle, body.pose.q, q);
        return { p: moved(clavicle, { p, q }, arm.a), q, pivot: p };
      }
      if (hand && amount > 0) {
        // Project remaining reach error onto the clavicle and spine angular
        // Jacobians and pelvis translation. Recheck both contacts each pass.
        for (let i = 0; i < 5; i++) {
          support();
          const body = torso(),
            arm = shoulder(active, body);
          const axis = goal.clone().sub(arm.p);
          const error =
            axis.length() - reach * (1 - 0.008 * MathUtils.smoothstep(d.length(), 0, 0.15));
          if (error <= 1e-5) break;
          axis.normalize();
          const spineAxis = arm.p.clone().sub(body.pivot).cross(axis);
          const clavicleAxis = arm.p.clone().sub(arm.pivot).cross(axis);
          const mobility = 0.05 * scale * scale;
          const step =
            (amount * error) / (spineAxis.lengthSq() + clavicleAxis.lengthSq() + mobility);
          lean.addScaledVector(spineAxis, step).clampLength(0, 0.65 * amount);
          shrug.addScaledVector(clavicleAxis, step).clampLength(0, 0.56 * amount);
          shift.addScaledVector(axis, mobility * step);
          shift.x = MathUtils.clamp(shift.x, -0.18 * scale * amount, 0.18 * scale * amount);
          shift.z = MathUtils.clamp(shift.z, -0.12 * scale * amount, 0.12 * scale * amount);
          shift.y = MathUtils.clamp(shift.y, -0.38 * scale * amount, 0.09 * scale * amount);
        }
      }
      support();
      if (hand) {
        // Approximate the horizontal centre of mass from the lower body,
        // upper trunk and reaching arm. Keep its projection over the stance.
        const body = torso();
        const mass = pelvis.p.clone().lerp(body.pose.p, 0.32).lerp(goal, 0.035);
        const a = active.leg.c.p,
          b = other.leg.c.p;
        const line = b.clone().sub(a).setY(0);
        const t = MathUtils.clamp(
          mass.clone().sub(a).dot(line) / Math.max(1e-8, line.lengthSq()),
          0,
          1,
        );
        const over = mass.sub(a).addScaledVector(line, -t);
        const correction = new Vector3(
          MathUtils.clamp(over.x, -0.07 * scale, 0.07 * scale) - over.x,
          0,
          MathUtils.clamp(over.z, -0.08 * scale, 0.17 * scale) - over.z,
        );
        shift.add(correction.clampLength(0, Math.min(0.16 * scale, delta.length() * 0.3) * amount));
        support();
      }
      turn(out, hip, new Quaternion(), pelvis.q);
      out.hips!.p = pelvis.p
        .clone()
        .sub(hip.p)
        .applyMatrix3(hipSpace)
        .add(new Vector3(...hip.pose.p))
        .toArray();
      const body = torso(true);
      // The neck absorbs some torso roll to keep the eyeline steady.
      turn(out, neck, body.pose.q, body.pose.q.clone().slerp(new Quaternion(), 0.64));
      for (const limb of limbs) {
        const { arm, leg } = limb;
        const movingFoot = foot && limb === active;
        const thigh = { p: moved(hip, pelvis, leg.a), q: pelvis.q };
        const ankle = movingFoot ? reachable(leg, thigh.p, goal) : leg.c.p;
        if (!limb.legIK) {
          const legPose = articulate(leg, thigh, ankle, false, limb.sign);
          turn(out, leg.a, pelvis.q, legPose.first);
          turn(out, leg.b, legPose.first, legPose.second);
          turn(out, leg.c, legPose.second, new Quaternion());
        } else if (movingFoot) {
          // Preserve the handle-to-ankle offset of any active heel/ball pivot.
          out[id] = { ...values[id], p: toWorld(origin.clone().sub(start).add(ankle)) };
        }
        const upper = shoulder(limb, body, true);
        if (hand && limb === active) {
          const tip = reachable(arm, upper.p, goal);
          const bent = articulate(arm, upper, tip, true, limb.sign);
          // Lead with the forearm. A soft limit on wrist lag keeps the
          // palm aligned through long reaches without a hard angular stop.
          const neutral = new Quaternion();
          const lag = 0.25 * Math.tanh(bent.second.angleTo(neutral) / 0.75);
          const wrist = bent.second.clone().rotateTowards(neutral, lag);
          if (!limb.armIK) {
            turn(out, arm.a, upper.q, bent.first);
            turn(out, arm.b, bent.first, bent.second);
            turn(out, arm.c, bent.second, wrist);
          } else {
            const q = new Quaternion(...values.root.q).multiply(wrist).multiply(arm.c.q);
            out[id] = { ...values[id], p: toWorld(tip), q: q.toArray() };
            out[limb.elbow] = {
              ...values[limb.elbow],
              p: toWorld(bent.mid.addScaledVector(bent.bend, 0.64 * arm.length)),
            };
          }
        } else {
          // Let free arms lag behind a turn and swing opposite the step.
          const swing = foot ? -0.58 * z * amount * (limb === active ? -1 : 1) : 0;
          const carry = rotate(new Vector3(swing, 0, 0)).multiply(
            upper.q.clone().slerp(new Quaternion(), 0.68),
          );
          if (!limb.armIK) turn(out, arm.a, upper.q, carry);
          else if (limb.free) {
            const p = moved(arm.a, { p: upper.p, q: carry }, arm.c);
            out[limb.hand] = { ...values[limb.hand], p: toWorld(p) };
          }
        }
      }
      return out;
    },
  };
}

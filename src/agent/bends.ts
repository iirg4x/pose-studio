import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { type BendId, type BendRule } from '../core/bendRules';
import { boneFollowing } from '../core/boneFollowing';
import { clone, rawForWorld, type ControlId, type Pose } from '../core/model';
import { keyControl, requireEditable, type Interpolation } from './keys';
import { applicableBends, PoseSampler, type Clip } from './poseSampler';
import { tolerance } from './physics';

type Measurement = ReturnType<PoseSampler['measure']>;
export function bendFailure(m: Measurement, rule: BendRule) {
  const angle = m.measuredDeg;
  if (angle === null)
    return { ...m, kind: 'bend' as const, rule: 'unmeasurable', limitDeg: null, excessDeg: null };
  const over = angle > rule.maxDeg + tolerance;
  if (!over && angle >= rule.minDeg - tolerance) return;
  const limitDeg = over ? rule.maxDeg : rule.minDeg;
  return {
    ...m,
    kind: 'bend' as const,
    rule: over ? 'maxBend' : 'minBend',
    limitDeg,
    excessDeg: Number(Math.abs(angle - limitDeg).toFixed(6)),
  };
}

/** FK rotates only the middle bone in the existing bend plane. IK moves the end target
 * along the reach, preserving the pole, orientation, foot pivot and both segment lengths. */
function bendTarget(
  sampler: PoseSampler,
  clip: Clip,
  m: Measurement,
  values: Record<ControlId, Pose>,
  degrees: number,
) {
  const p = clip.project,
    { rig } = sampler;
  const { start, mid, end } = sampler.chain(m.id);
  const upper = mid.clone().sub(start),
    lower = end.clone().sub(mid);
  const id = m.control,
    goal = { ...values[id] };
  if (m.measuredDeg === null) throw Error('A limb segment has zero or invalid length.');
  if (boneFollowing(p, m.frame)[id]?.target !== undefined)
    throw Error(id + ' follows an attachment. Edit its source instead.');
  if (m.mode === 'fk') {
    const bone = rig.bodyBone(id);
    const axis = new Vector3().crossVectors(upper, lower);
    // A straight chain has no unique bend plane. Use Manny's pole as a direction hint.
    if (axis.lengthSq() < 1e-16) {
      axis.crossVectors(new Vector3(...values[m.id].p).sub(start), upper);
      if (axis.lengthSq() < 1e-16)
        axis.crossVectors(
          Math.abs(upper.clone().normalize().y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0),
          upper,
        );
    }
    const delta = new Quaternion().setFromAxisAngle(
      axis.normalize(),
      MathUtils.degToRad(degrees - m.measuredDeg),
    );
    // Convert both directions through the same parent basis. Reconstructing a
    // world quaternion loses precision on mirrored or slightly scaled bones.
    const inverse = bone.parent!.matrixWorld.clone().invert();
    const turn = new Quaternion().setFromUnitVectors(
      lower.clone().transformDirection(inverse),
      lower.clone().applyQuaternion(delta).transformDirection(inverse),
    );
    const q = turn.multiply(bone.quaternion).normalize();
    const world = bone
      .parent!.matrixWorld.clone()
      .multiply(new Matrix4().compose(bone.position, q, bone.scale));
    const input = rig.inputForWorld(id, world);
    const local = new Quaternion();
    input.decompose(new Vector3(), local, new Vector3());
    goal.q = rig.offsetBase(id).invert().multiply(local).normalize().toArray();
    return { q: rawForWorld(p, id, m.frame, goal).q };
  }
  const a = upper.length(),
    b = lower.length();
  const distance = Math.sqrt(
    Math.max(0, a * a + b * b + 2 * a * b * Math.cos(MathUtils.degToRad(degrees))),
  );
  const direction = end.clone().sub(start);
  if (direction.lengthSq() < 1e-14) direction.copy(upper);
  const dest = start.addScaledVector(direction.normalize(), distance);
  if (m.joint === 'knee') {
    const pivot = rig.footTarget(m.id.at(-1)!, values);
    dest.sub(new Vector3(...pivot.p).sub(new Vector3(...goal.p)));
  }
  goal.p = dest.toArray();
  return { p: rawForWorld(p, id, m.frame, goal).p };
}

export function keyBend(
  sampler: PoseSampler,
  clip: Clip,
  frame: number,
  id: BendId,
  degrees: number,
  interpolation?: Interpolation,
) {
  const p = clip.project;
  if (!applicableBends(p).includes(id) || !Number.isFinite(degrees) || degrees < 0 || degrees > 180)
    throw Error('Expected an available bend and an angle from 0 to 180 degrees: ' + id);
  const values = sampler.solve(clip, frame);
  const m = sampler.measure(p, frame, id);
  requireEditable(p, m.control, frame);
  const saved = clone(p.tracks[m.control]);
  try {
    let target = degrees,
      after = m;
    // With IK the solver clamps extreme reaches and floating-point rest axes can
    // slightly change the end distance. Refine against the actual solved angle.
    for (let attempt = 0; attempt < 3; attempt++) {
      const patch = bendTarget(sampler, clip, m, values, target);
      keyControl(p, m.control, frame, patch, interpolation);
      sampler.solve(clip, frame);
      after = sampler.measure(p, frame, id);
      if (after.measuredDeg === null) break;
      const residual = degrees - after.measuredDeg;
      if (Math.abs(residual) <= tolerance) return { ...after, previousDeg: m.measuredDeg };
      if (m.mode !== 'ik' || Math.abs(residual) > 0.1) break;
      target = MathUtils.clamp(target + residual, 0, 180);
    }
    throw Error(
      `${id} at frame ${frame} requested ${degrees}°, solved ${after.measuredDeg}°. Check the rig, layer or curve.`,
    );
  } catch (error) {
    p.tracks[m.control] = saved;
    throw error;
  }
}

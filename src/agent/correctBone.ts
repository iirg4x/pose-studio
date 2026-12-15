import { Quaternion, Vector3 } from 'three';
import { limitsForBone } from '../core/boneLimits';
import { boneFollowing } from '../core/boneFollowing';
import { clone, rawForWorld, type ControlId, type Pose } from '../core/model';
import { keyControl, type KeyPatch } from './keys';
import { inspectBone } from './physics';
import { type Clip, type PoseSampler } from './poseSampler';

type Inspection = ReturnType<typeof inspectBone>;

/** Keep IK mode, pole and foot roll. A proximal rotation transports the whole
 * reach and pole around its joint. A wrist/ankle edit changes the orientation
 * of the end control, accounting for any heel and ball roll. */
function ikEdits(
  sampler: PoseSampler,
  name: string,
  problem: Inspection,
  values: Record<ControlId, Pose>,
) {
  const rig = sampler.rig,
    id = problem.control!;
  const arm = id.startsWith('hand'),
    suffix = id.endsWith('_l') ? 'l' : 'r';
  const pole: ControlId = `${arm ? 'elbow' : 'knee'}_${suffix}`;
  const bone = rig.bones.get(name)!;
  const edits = new Map<ControlId, Pose>();
  const tip = { ...values[id] };
  const { start, mid, end } = sampler.chain(pole);
  const dest = end.clone();
  if (problem.desired) {
    const basis = bone.parent!.getWorldQuaternion(new Quaternion()).normalize();
    const turn = basis
      .clone()
      .multiply(problem.desired)
      .multiply(bone.quaternion.clone().normalize().invert())
      .multiply(basis.invert())
      .normalize();
    if (id === name) {
      // A constrained solver can stop short. Preserve the original target
      // when only the wrist or ankle orientation needs correction.
      if (!problem.position) dest.fromArray(arm ? tip.p : rig.footTarget(suffix, values).p);
      tip.q = turn
        .multiply(new Quaternion(...tip.q))
        .normalize()
        .toArray();
    } else {
      const center = rig.position(name);
      dest.sub(center).applyQuaternion(turn).add(center);
      const hint = mid.clone().sub(center).applyQuaternion(turn).add(center);
      edits.set(pole, { ...values[pole], p: hint.toArray() });
    }
  }
  if (problem.position) {
    const first = rig.rest.get((arm ? 'lowerarm_' : 'calf_') + suffix)!.p.length();
    const second = rig.rest.get(id)!.p.length();
    dest
      .sub(start)
      .clampLength(0, first + second - 0.00011)
      .add(start);
  }
  if (!arm) {
    const pivot = rig.footTarget(suffix, { ...values, [id]: tip });
    dest.sub(new Vector3(...pivot.p).sub(new Vector3(...tip.p)));
  }
  tip.p = dest.toArray();
  edits.set(id, tip);
  return edits;
}

export function correctBone(sampler: PoseSampler, clip: Clip, frame: number, name: string) {
  const p = clip.project,
    { rig } = sampler;
  const limit = limitsForBone(name, p.boneLimits);
  const values = sampler.solve(clip, frame);
  const before = inspectBone(rig, p, frame, name, limit);
  if (!before.failures.length) return;
  const id = before.control;
  if (!id) throw Error('Derived helper. Correct the source attachment or solver.');
  const bone = rig.bones.get(name)!;
  const edits = new Map<ControlId, KeyPatch>();
  if (before.mode === 'ik') {
    for (const [control, target] of ikEdits(sampler, name, before, values)) {
      const raw = rawForWorld(p, control, frame, target);
      const patch: KeyPatch = {};
      if (target.p.some((v, i) => Math.abs(v - values[control].p[i]) > 1e-8)) patch.p = raw.p;
      if (target.q !== values[control].q) patch.q = raw.q;
      if (patch.q || patch.p) edits.set(control, patch);
    }
  } else {
    const target = { ...values[id] };
    if (before.desired) {
      // Remove the evaluated basis, including automatic twist distribution and
      // finger grip, so their effects are not applied twice on the next solve.
      target.q =
        name === 'root'
          ? before.desired.toArray()
          : new Quaternion(...target.q)
              .multiply(bone.quaternion.clone().normalize().invert())
              .multiply(before.desired)
              .normalize()
              .toArray();
    }
    if (before.position)
      target.p = new Vector3(...target.p).add(before.position).sub(bone.position).toArray();
    const raw = rawForWorld(p, id, frame, target);
    edits.set(id, {
      ...(before.desired ? { q: raw.q } : {}),
      ...(before.position ? { p: raw.p } : {}),
    });
  }
  const saved = new Map([...edits.keys()].map((control) => [control, clone(p.tracks[control])]));
  try {
    for (const [control, patch] of edits) {
      if (boneFollowing(p, frame)[control])
        throw Error(control + ' is controlled by an attachment.');
      keyControl(p, control, frame, patch);
    }
    sampler.solve(clip, frame);
    const after = inspectBone(rig, p, frame, name, limit);
    if (after.failures.length)
      throw Error('Could not satisfy the limits with the current rig, mode or layer.');
    return {
      id: name,
      bone: name,
      frame,
      control: id,
      mode: before.mode,
      previous: before.metrics,
      measured: after.metrics,
    };
  } catch (error) {
    for (const [control, track] of saved) p.tracks[control] = track;
    throw error;
  }
}

import { MathUtils, Quaternion, Vector3 } from 'three';
import { clone, matrix, sample, type ControlId } from '../core/model';
import { trackFrames } from '../core/timelineKeys';
import { orientation, position } from './contactGeometry';
import { doorIds, leverGripBasis } from './doorMotion';
import { openCurl, gripAtRelease } from './followGrip';
import { keyControl } from './keys';
import { extensionDeg, leverGrip, leverWrap } from './leverGrip';
import type { PhysicalFailure } from './motionAudit';
import type { Clip, PoseSampler } from './poseSampler';

/** Refit only existing hand keys in a failed contact span. A displaced
 * hinge, shoulder or elbow needs a new reach, never a wrist stretch.
 * Keep the independent timed opening of each finger during release. */
export function repairLever(sampler: PoseSampler, clip: Clip, issue: PhysicalFailure) {
  const { project: p } = clip;
  const door = p.physicalModel?.door;
  if (
    !door ||
    issue.other !== doorIds.handle ||
    !issue.bone.endsWith('_' + door.side) ||
    issue.frame < door.touch ||
    issue.frame > door.release ||
    p.layers?.length ||
    p.bodyBase ||
    p.mirrorLinks ||
    p.motionRig ||
    p.ikReference ||
    Object.keys(clip.drafts).length
  )
    throw Error(issue.remedy);
  const hand = door.side === 'r' ? 'hand_r' : 'hand_l';
  const wrist = door.side === 'r' ? 'wrist_r' : 'wrist_l';
  const { grip, q } = leverGrip(door.side);
  const basis = leverGripBasis(door.side, extensionDeg).multiply(q.invert());
  const targets = new Map<ControlId, number[]>();
  const original = { [hand]: clone(p.tracks[hand]), [wrist]: clone(p.tracks[wrist]) };
  const keys = (id: ControlId) => {
    const t = p.tracks[id];
    if (
      t.additive ||
      t.basis ||
      t.spaces.length ||
      t.following?.length ||
      t.layerReference ||
      t.cameraSpace ||
      Object.values(t.curves ?? {}).some((c) => c?.modifiers.some((m) => m.enabled))
    )
      throw Error(issue.remedy);
    return trackFrames(t).filter(
      (f) => f >= door.touch && f <= door.release && f >= issue.from - 1e-6 && f <= issue.to + 1e-6,
    );
  };
  const mark = (id: ControlId, f: number) => targets.set(id, [...(targets.get(id) ?? []), f]);
  const rig = sampler.rig;
  try {
    for (const f of keys(wrist)) {
      const handle = matrix(sampler.solve(clip, f)[doorIds.handle]);
      const goal = position(handle);
      const world = orientation(handle).multiply(basis);
      const current = orientation(rig.bones.get(hand)!.matrixWorld);
      if (world.angleTo(current) < MathUtils.degToRad(0.1)) continue;
      const point = grip.clone().applyQuaternion(world).add(rig.position(hand));
      if (point.distanceTo(goal) > 0.0007)
        throw Error('Bring the shoulder and elbow back into reach before restoring the wrist.');
      const next = new Quaternion(...sample(p.tracks[wrist], f).q)
        .multiply(current.invert())
        .multiply(world)
        .normalize();
      keyControl(p, wrist, f, { q: next.toArray() }, 'linear');
      sampler.solve(clip, f);
      const actual = new Vector3().copy(grip).applyMatrix4(rig.bones.get(hand)!.matrixWorld);
      if (actual.distanceTo(goal) > 0.0007) throw Error(issue.remedy);
      mark(wrist, f);
    }
    for (const f of keys(hand)) {
      const wanted = leverWrap.map((v, j) =>
        MathUtils.lerp(openCurl, v, gripAtRelease(j, (door.release - f) / p.fps)),
      );
      if (sample(p.tracks[hand], f).grip.every((v, j) => Math.abs(v - wanted[j]) <= 1e-5)) continue;
      keyControl(p, hand, f, { grip: wanted });
      mark(hand, f);
    }
    if (!targets.size) throw Error(issue.remedy);
    return [...targets].map(([id, frames]) => ({
      id,
      control: id,
      frame: issue.frame,
      frames,
      rule: issue.rule,
    }));
  } catch (e) {
    p.tracks[hand] = original[hand];
    p.tracks[wrist] = original[wrist];
    throw e;
  }
}

import { Quaternion } from 'three';
import { canInsertCurveKey } from '../core/curveLocks';
import { keyCurveFromPose } from '../core/curves';
import { clone, sample, type ControlId } from '../core/model';
import { trackFrames } from '../core/timelineKeys';
import { indexPad, pointedGrip } from './armAim';
import { orientation } from './contactGeometry';
import { keyControl, requireEditable } from './keys';
import type { PhysicalFailure } from './motionAudit';
import type { Clip, PoseSampler } from './poseSampler';
import { vec } from './worldTracks';

/** Repair an edited finger or wrist on a generated plunger. Never
 * move the panel, support, shoulder or timing to hide a missed mark.
 * A rotation preserves the radius of the tip around the wrist. */
export function repairPress(sampler: PoseSampler, clip: Clip, issue: PhysicalFailure) {
  const { project: p } = clip;
  const load = p.physicalModel?.loads?.find(
    (l) => l.spring && l.body === issue.bone && l.from <= issue.frame && l.to >= issue.frame,
  );
  if (
    !load?.spring ||
    issue.rule !== 'handSlip' ||
    p.layers?.length ||
    p.bodyBase ||
    p.mirrorLinks ||
    p.motionRig ||
    p.ikReference ||
    Object.keys(clip.drafts).length
  )
    throw Error(issue.remedy);
  const { cap } = load.spring,
    side = issue.bone.endsWith('_r') ? 'r' : 'l';
  const hand = `hand_${side}` as const,
    wrist = `wrist_${side}` as const;
  const panel = p.props?.[cap],
    pad = indexPad(side);
  if (
    !panel ||
    panel.scale !== 1 ||
    panel.offset.some(Boolean) ||
    panel.rotation.some(Boolean) ||
    pad.some((x, i) => x !== load.offset?.[i])
  )
    throw Error(issue.remedy);
  const originals = { [hand]: clone(p.tracks[hand]), [wrist]: clone(p.tracks[wrist]) };
  for (const id of [hand, wrist]) {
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
  }
  const digits = p.tracks[hand].curves?.index;
  const curls = new Set(digits?.keys.map((k) => k.frame));
  const rotations = new Set(trackFrames(p.tracks[wrist]));
  const frames = [...new Set([...curls, ...rotations])]
    .filter(
      (f) =>
        f >= load.from && f <= load.to && f >= issue.from - 0.000001 && f <= issue.to + 0.000001,
    )
    .sort((a, b) => a - b);
  const edits = new Map<ControlId, number[]>();
  const record = (id: ControlId, frame: number) => edits.set(id, [...(edits.get(id) ?? []), frame]);
  const tip = () => vec(pad).applyMatrix4(sampler.rig.bones.get(issue.bone)!.matrixWorld);
  try {
    for (const frame of frames) {
      const goal = vec(sampler.solve(clip, frame)[cap].p);
      const before = tip().distanceTo(goal);
      if (before < 0.001) continue;
      const grip = sample(p.tracks[hand], frame);
      if (curls.has(frame) && Math.abs(grip.grip[1] - pointedGrip[1]) > 1e-6) {
        requireEditable(p, hand, frame, true);
        if (!canInsertCurveKey(p.tracks[hand], 'index', frame))
          throw Error('The finger channel is locked.');
        grip.grip[1] = pointedGrip[1];
        keyCurveFromPose(p.tracks[hand], frame, grip, ['index']);
        record(hand, frame);
        sampler.solve(clip, frame);
      }
      if (tip().distanceTo(goal) > 0.001) {
        if (!rotations.has(frame)) throw Error(issue.remedy);
        const root = sampler.rig.position(hand);
        const actual = tip().sub(root),
          target = goal.clone().sub(root);
        if (Math.abs(actual.length() - target.length()) > 0.001)
          throw Error('Move the arm back into reach before correcting the wrist.');
        const basis = orientation(sampler.rig.bones.get(hand)!.matrixWorld);
        const swing = new Quaternion().setFromUnitVectors(actual.normalize(), target.normalize());
        const q = new Quaternion(...sample(p.tracks[wrist], frame).q)
          .multiply(basis.clone().invert())
          .multiply(swing)
          .multiply(basis)
          .normalize();
        keyControl(p, wrist, frame, { q: q.toArray() });
        record(wrist, frame);
        sampler.solve(clip, frame);
      }
      if (tip().distanceTo(goal) >= Math.min(0.001, before)) throw Error(issue.remedy);
    }
    if (!edits.size) throw Error(issue.remedy);
    return [...edits].map(([id, frames]) => ({
      id,
      control: id,
      marker: issue.bone,
      frame: issue.frame,
      frames,
      rule: issue.rule,
    }));
  } catch (e) {
    p.tracks[hand] = originals[hand];
    p.tracks[wrist] = originals[wrist];
    throw e;
  }
}

import { Matrix4, Vector3 } from 'three';
import { keyLinkedControl, linkedPoseDrafts } from '../core/linkedPose';
import { controlEnabled, sample, visibleControls, type ControlId, type V3 } from '../core/model';
import { trackFrames } from '../core/timelineKeys';
import { captureMannyFollow } from '../scene/mannyFollow';
import { keyControl, requireEditable, validArray, type KeyPatch } from './keys';
import { checkFrame, type Clip, type PoseSampler } from './poseSampler';

/** The same whole-body solve as dragging in Animate. The effector may stop
 * short of the requested position, so report the real endpoint and residual. */
export function reach(
  sampler: PoseSampler,
  clip: Clip,
  frame: number,
  control: ControlId,
  position: V3,
  strength = 1,
) {
  const p = clip.project;
  requireEditable(p, control, frame);
  if (
    !validArray(position, 3, 999999) ||
    !Number.isFinite(strength) ||
    strength < 0 ||
    strength > 1
  )
    throw Error('Reach needs a world position in metres and strength from 0 to 1.');
  sampler.solve(clip, frame);
  const solve = captureMannyFollow(sampler.rig, p, frame, {}, control);
  if (!solve)
    throw Error(
      'Body follow is unavailable. Choose an active Manny hand, foot or hips without conflicting links.',
    );
  const target = new Vector3(...position);
  const goals = solve.solve(new Matrix4().setPosition(target), strength);
  const drafts = linkedPoseDrafts(p, frame, {}, goals, control);
  const changed = Object.keys(drafts) as ControlId[];
  if (Object.keys(goals).length && !changed.length)
    throw Error('Body follow could not key the requested controls.');
  for (const id of changed) keyLinkedControl(p, id, frame, drafts[id]!);
  sampler.solve(clip, frame);
  const actual = sampler.rig.bodyBone(control).getWorldPosition(new Vector3());
  return {
    frame,
    control,
    changed,
    requested: position,
    actual: actual.toArray(),
    errorMeters: actual.distanceTo(target),
  };
}

/** Repeat the sampled channels of specified controls, or the moving controls of the active layer.
 * Restrict automatic copying to authored channels, leaving unrelated static tracks untouched. */
export function copyPose(clip: Clip, from: number, frame: number, controls?: ControlId[]) {
  const p = clip.project;
  checkFrame(p, from);
  checkFrame(p, frame);
  const ids =
    controls ??
    visibleControls(p.editing, p).filter(
      (id) =>
        ((controlEnabled(p, id, frame) && controlEnabled(p, id, from)) || id.startsWith('hand_')) &&
        trackFrames(p.tracks[id]).length > 1,
    );
  if (!ids.length) throw Error('No controls to copy. Supply control IDs or animate a track first.');
  for (const id of ids) {
    const track = p.tracks[id];
    const value = sample(track, from);
    const keyed = (pattern: RegExp) =>
      controls !== undefined ||
      track.keys.length > 1 ||
      Object.keys(track.curves ?? {}).some((c) => pattern.test(c));
    const patch: KeyPatch = {};
    if (controlEnabled(p, id, frame) && controlEnabled(p, id, from)) {
      if (keyed(/^p[xyz]$/)) patch.p = value.p;
      if (keyed(/^[rq][xyzw]$/)) patch.q = value.q;
    } else if (controls && !id.startsWith('hand_')) {
      throw Error('Cannot copy a control across inactive limb modes: ' + id);
    }
    if (id.startsWith('hand_') && keyed(/^(thumb|index|middle|ring|pinky)$/))
      patch.grip = value.grip;
    if (id === 'camera' && keyed(/^fov$/)) patch.fov = value.fov;
    if (Object.keys(patch).length) keyControl(p, id, frame, patch);
  }
  return { from, frame, controls: ids };
}

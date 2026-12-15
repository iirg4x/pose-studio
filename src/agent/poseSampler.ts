import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { bendIds, type BendId } from '../core/bendRules';
import { boneFollowing } from '../core/boneFollowing';
import { controllerConstraints } from '../core/controllerConstraints';
import type { AnimationEntry } from '../core/library';
import {
  CAMERA_REFERENCE,
  evaluate,
  forLayer,
  layerFrame,
  limbMode,
  matrix,
  type ControlId,
  type LimbId,
  type Project,
} from '../core/model';
import { trackFrames } from '../core/timelineKeys';
import { AttachmentSolver } from '../scene/attachments';
import type { MannyRig } from '../scene/rig';

export type Clip = Pick<AnimationEntry, 'project' | 'frame' | 'drafts'>;
export const applicableBends = (p: Project) =>
  bendIds.filter((id) => p.editing === 'body' || id.startsWith('elbow'));

export function checkFrame(p: Project, frame: number) {
  if (!Number.isFinite(frame) || frame < 0 || frame > p.end)
    throw Error('Frame must be between 0 and ' + p.end + '.');
  return frame;
}

/** Every display frame, plus subframe keys, mode changes and the unkeyed preview if present. */
export function clipFrames(clip: Clip, frame?: number) {
  const p = clip.project;
  if (frame !== undefined) return [checkFrame(p, frame)];
  const frames = new Set(Array.from({ length: p.end + 1 }, (_, i) => i));
  const add = (at: number) => {
    if (at >= 0 && at <= p.end) frames.add(at);
  };
  if (Object.keys(clip.drafts).length) add(clip.frame);
  const collect = (source: Project) => {
    const scale = p.fps / source.fps;
    for (const tracks of new Set([source.tracks, ...(source.layers ?? []).map((l) => l.tracks)]))
      for (const track of Object.values(tracks))
        for (const f of trackFrames(track)) if (f <= source.end) add(f * scale);
    for (const keys of Object.values(source.limbModes?.[source.editing] ?? {}))
      for (const key of keys) add(key.frame * scale);
    if (source.bodyBase?.enabled) collect(source.bodyBase.source);
  };
  collect(p);
  return [...frames].sort((a, b) => a - b);
}

export function limbFor(id: BendId): LimbId {
  return `${id.startsWith('elbow') ? 'arm' : 'leg'}_${id.endsWith('_l') ? 'l' : 'r'}`;
}

/** Operates on a private Manny skeleton. Never seeks, poses, or renders the live viewport. */
export class PoseSampler {
  private attachments = new AttachmentSolver();

  constructor(readonly rig: MannyRig) {}

  solve(clip: Clip, frame: number) {
    const p = clip.project;
    checkFrame(p, frame);
    const values = evaluate(p, frame, frame === clip.frame ? clip.drafts : {});
    const modes = Object.fromEntries(
      bendIds.map((id) => [limbFor(id), limbMode(p, limbFor(id), frame)]),
    );
    const rig = this.rig;
    rig.floating = p.editing === 'firstPerson' && p.bodyBase?.source.editing !== 'body';
    rig.setMotionRig(p.motionRig);
    rig.apply(
      values,
      modes,
      boneFollowing(p, frame),
      p.ikReference === 'fk',
      controllerConstraints(p),
    );
    const scene = new Matrix4();
    if (p.editing === 'firstPerson') {
      const body = evaluate(forLayer(p, 'body'), layerFrame(p, 'body', frame));
      scene
        .copy(matrix(body.root))
        .multiply(matrix(values.camera))
        .multiply(matrix(CAMERA_REFERENCE).invert());
    }
    this.attachments.apply(rig, values, p, frame, scene);
    return values;
  }

  chain(id: BendId) {
    const arm = id.startsWith('elbow'),
      side = id.endsWith('_l') ? 'l' : 'r';
    const start = this.rig.position((arm ? 'upperarm_' : 'thigh_') + side);
    const mid = this.rig.position((arm ? 'lowerarm_' : 'calf_') + side);
    const end = this.rig.position((arm ? 'hand_' : 'foot_') + side);
    return { start, mid, end };
  }

  measure(p: Project, frame: number, id: BendId) {
    const { start, mid, end } = this.chain(id);
    const upper = mid.clone().sub(start),
      lower = end.clone().sub(mid);
    const angle = MathUtils.radToDeg(
      Math.atan2(new Vector3().crossVectors(upper, lower).length(), upper.dot(lower)),
    );
    const mode = limbMode(p, limbFor(id), frame);
    const arm = id.startsWith('elbow'),
      suffix = id.endsWith('_l') ? 'l' : 'r';
    const control: ControlId =
      mode === 'ik'
        ? `${arm ? 'hand' : 'foot'}_${suffix}`
        : `${arm ? 'forearm' : 'shin'}_${suffix}`;
    return {
      id,
      bone: (arm ? 'lowerarm_' : 'calf_') + suffix,
      joint: arm ? 'elbow' : 'knee',
      side: suffix === 'l' ? 'left' : 'right',
      frame,
      mode,
      control,
      measuredDeg:
        upper.lengthSq() > 1e-16 && lower.lengthSq() > 1e-16 && Number.isFinite(angle)
          ? Number(angle.toFixed(6))
          : null,
    };
  }

  bone(name: string) {
    const bone = this.rig.bones.get(name);
    if (!bone) throw Error('Unknown bone: ' + name);
    return {
      p: bone.getWorldPosition(new Vector3()).toArray(),
      q: bone.getWorldQuaternion(new Quaternion()).toArray(),
    };
  }
}

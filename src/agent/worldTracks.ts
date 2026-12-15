import { Matrix4, Quaternion, Vector3 } from 'three';
import { isProp } from '../core/assets';
import { activeAnimationLayer } from '../core/layers';
import {
  matrix,
  sample,
  type ControlId,
  type Pose,
  type Project,
  type Q4,
  type V3,
} from '../core/model';
import { trackFrames } from '../core/timelineKeys';
import { orientation, position, round, xyz } from './contactGeometry';
import { keyControl, requireControl, requireEditable, validArray, type KeyPatch } from './keys';
import { range, shape, vector } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';

export const smooth = (t: number) => t * t * t * (10 + t * (-15 + 6 * t));
export const arc = (t: number) => 64 * t ** 3 * (1 - t) ** 3;
export const vec = (p: V3) => new Vector3(...p);
export function requireDirectTrack(p: Project, id: ControlId) {
  const layer = activeAnimationLayer(p);
  if (
    p.editing !== 'body' ||
    p.bodyBase?.enabled ||
    (layer && (layer.static || layer.kind !== 'base')) ||
    p.layers?.some((l) => l.kind !== 'base' && l.enabled && l.weight > 0)
  )
    throw Error('World-space baking needs a full-body base animation. Bake active layers first.');
  requireControl(p, id);
  const track = p.tracks[id];
  if (
    track.following?.length ||
    track.spaces?.length ||
    track.additive ||
    track.basis ||
    track.layerReference ||
    track.cameraSpace ||
    Object.values(track.curves ?? {}).some((c) => c?.modifiers.some((m) => m.enabled))
  )
    throw Error('Bake driven tracks, attachments or modifiers first: ' + id);
  return track;
}

export function directTrack(
  p: Project,
  id: ControlId,
  from: number,
  to: number,
  gripOnly = false,
  subdivisions = 1,
) {
  const track = requireDirectTrack(p, id);
  // Dense edits may replace every key on their own sampling grid.
  // Any key between those samples is still protected against loss.
  if (
    trackFrames(track).some(
      (f) => f >= from && f <= to && Math.round(f * subdivisions) / subdivisions !== f,
    )
  )
    throw Error('Preserve subframe keys by baking to display frames first: ' + id);
  for (let i = 0; i <= (to - from) * subdivisions; i++)
    requireEditable(
      p,
      id,
      subdivisions === 1 ? from + i : (from * subdivisions + i) / subdivisions,
      gripOnly,
    );
}

export interface Write {
  id: ControlId;
  frame: number;
  patch: KeyPatch;
}
/** Resolve all desired poses against the unmodified input. Key only after sampling
 * so inserted interpolation cannot become a later target. */
export function bake(
  p: Project,
  edits: Write[],
  interpolation: 'linear' | 'bezier' = 'bezier',
  subdivisions = 1,
) {
  const groups = new Map<ControlId, { min: number; max: number }>();
  for (const { id, frame } of edits) {
    const group = groups.get(id);
    groups.set(id, {
      min: Math.min(group?.min ?? frame, frame),
      max: Math.max(group?.max ?? frame, frame),
    });
  }
  for (const [id, g] of groups) {
    const spans = edits.filter((e) => e.id === id).map((e) => e.frame);
    if (
      (g.max - g.min) * subdivisions + 1 === spans.length &&
      spans.every((f, i) => f === (g.min * subdivisions + i) / subdivisions)
    )
      directTrack(p, id, g.min, g.max, false, subdivisions);
    else for (const f of spans) directTrack(p, id, f, f);
  }
  for (const { id, frame, patch } of edits) keyControl(p, id, frame, patch, interpolation);
  return [...groups.keys()];
}

export function worldTransform(
  sampler: PoseSampler,
  values: Record<ControlId, Pose>,
  name: string,
) {
  if (name === 'hips') name = 'pelvis';
  if (name === 'root') return matrix(values.root);
  const bone = sampler.rig.bones.get(name);
  if (bone) return bone.matrixWorld.clone();
  if (isProp(name) && Object.hasOwn(values, name)) return matrix(values[name as ControlId]);
  throw Error('Unknown world body: ' + name);
}

/** Convert a desired world joint position to the editable track. Foot roll pivots
 * operate downstream of the foot target, so invert their full rigid transform. */
export function worldPatch(
  sampler: PoseSampler,
  clip: Clip,
  frame: number,
  values: Record<ControlId, Pose>,
  id: ControlId,
  wanted: Vector3,
  rotation?: Quaternion,
): KeyPatch {
  const rig = sampler.rig,
    p = clip.project;
  const patch: KeyPatch = {};
  if (id === 'hips') {
    const pelvis = rig.bones.get('pelvis')!,
      parent = pelvis.parent!.matrixWorld;
    patch.p = wanted
      .clone()
      .applyMatrix4(parent.clone().invert())
      .sub(rig.rest.get('pelvis')!.p)
      .toArray();
    if (rotation)
      patch.q = rig.rest
        .get('pelvis')!
        .q.clone()
        .invert()
        .multiply(orientation(parent).invert())
        .multiply(rotation)
        .normalize()
        .toArray();
    return patch;
  }
  if (id === 'root') {
    patch.p = wanted.toArray();
    if (rotation) patch.q = rotation.toArray();
    return patch;
  }
  const target = matrix(values[id]);
  const offset = id.startsWith('foot_')
    ? target
        .clone()
        .invert()
        .multiply(matrix(rig.footTarget(id.at(-1)!, values)))
    : new Matrix4();
  const q = rotation ?? orientation(target.clone().multiply(offset));
  const local = matrix(values.root)
    .invert()
    .multiply(new Matrix4().makeRotationFromQuaternion(q).setPosition(wanted))
    .multiply(offset.invert());
  patch.p = position(local).toArray();
  if (rotation) patch.q = orientation(local).toArray();
  // Keep the authored quaternion hemisphere on a quaternion track.
  if (
    patch.q &&
    new Quaternion(...sample(p.tracks[id], frame).q).dot(new Quaternion(...patch.q)) < 0
  )
    patch.q = patch.q.map((n) => -n) as Q4;
  return patch;
}

export interface PathOptions {
  control: ControlId;
  points: { frame: number; p: V3; q?: Q4; arc?: V3 }[];
  relativeTo?: string;
  offset?: V3;
  ease?: 'smooth' | 'linear';
  requireMm?: number;
}
export function followPath(sampler: PoseSampler, clip: Clip, options: PathOptions) {
  const p = clip.project,
    { control: id, points, offset, relativeTo, requireMm, ease = 'smooth' } = options;
  requireControl(p, id);
  if (!/^(root|hips|hand_[lr]|foot_[lr])$/.test(id) && !isProp(id))
    throw Error('Path needs root, hips, an IK hand or foot, or a prop.');
  if (!Array.isArray(points) || points.length < 2 || points.length > p.end + 1)
    throw Error('Use at least two ordered path points.');
  if (!['smooth', 'linear'].includes(ease)) throw Error('Path ease is smooth or linear.');
  if (offset !== undefined) vector(offset, 'path offset', 10);
  if (requireMm !== undefined) range(requireMm, 'requireMm', 0, 1e5);
  if (
    relativeTo !== undefined &&
    (typeof relativeTo !== 'string' ||
      relativeTo === id ||
      (id === 'hips' && relativeTo === 'pelvis') ||
      (!sampler.rig.bones.has(relativeTo) && !Object.hasOwn(p.props ?? {}, relativeTo)))
  )
    throw Error('Path reference must be a distinct solved bone or project prop.');
  for (let i = 0; i < points.length; i++) {
    const v = points[i];
    shape(v, ['frame', 'p', 'q', 'arc']);
    if (
      !Number.isInteger(v.frame) ||
      v.frame < 0 ||
      v.frame > p.end ||
      (i > 0 && v.frame <= points[i - 1].frame)
    )
      throw Error('Use ascending integer frames inside the clip.');
    vector(v.p, 'path point');
    if (v.arc !== undefined) {
      if (i === points.length - 1)
        throw Error('An arc belongs to the beginning of a path segment.');
      vector(v.arc, 'path arc');
    }
    if (
      (v.q !== undefined) !== (points[0].q !== undefined) ||
      (v.q !== undefined &&
        (!validArray(v.q, 4, 1.001) || Math.abs(Math.hypot(...v.q) - 1) > 0.001))
    )
      throw Error('Use unit quaternions on all path points or omit them all.');
  }
  const start = points[0].frame,
    end = points.at(-1)!.frame;
  directTrack(p, id, start, end);
  const path = (f: number, values: Record<ControlId, Pose>) => {
    let k = 0;
    while (k + 2 < points.length && points[k + 1].frame < f) k++;
    const a = points[k],
      b = points[k + 1],
      t = (f - a.frame) / (b.frame - a.frame);
    const u = ease === 'smooth' ? smooth(t) : t;
    const pos = vec(a.p).lerp(vec(b.p), u);
    if (a.arc) pos.addScaledVector(vec(a.arc), arc(t));
    const q = a.q
      ? new Quaternion(...a.q).normalize().slerp(new Quaternion(...b.q!).normalize(), u)
      : undefined;
    if (relativeTo) {
      const m = worldTransform(sampler, values, relativeTo);
      pos.applyMatrix4(m);
      q?.premultiply(orientation(m));
    }
    return { pos, q };
  };
  const edits: Write[] = [];
  for (let f = start; f <= end; f++) {
    const values = sampler.solve(clip, f);
    const { pos, q } = path(f, values);
    const desired = pos.clone();
    if (offset)
      desired.sub(
        vec(offset).applyQuaternion(q ?? orientation(worldTransform(sampler, values, id))),
      );
    edits.push({ id, frame: f, patch: worldPatch(sampler, clip, f, values, id, desired, q) });
  }
  // Clamped Bezier endpoints introduce acceleration even at constant speed.
  bake(p, edits, ease === 'linear' ? 'linear' : 'bezier');
  let worst = {
    frame: start,
    errorMeters: -1,
    requested: [0, 0, 0] as V3,
    actual: [0, 0, 0] as V3,
  };
  let angle = 0;
  const substeps = p.physicalModel?.substeps ?? 2;
  if (![1, 2, 3, 4].includes(substeps)) throw Error('Invalid path sampling.');
  for (let i = start * substeps; i <= end * substeps; i++) {
    const f = i / substeps,
      values = sampler.solve(clip, f);
    const { pos, q } = path(f, values);
    const m = worldTransform(sampler, values, id);
    const actual = (offset ? vec(offset) : new Vector3()).applyMatrix4(m);
    const errorMeters = pos.distanceTo(actual);
    if (errorMeters > worst.errorMeters)
      worst = { frame: round(f), errorMeters, requested: xyz(pos), actual: xyz(actual) };
    if (q) angle = Math.max(angle, (q.angleTo(orientation(m)) * 180) / Math.PI);
  }
  if (requireMm !== undefined && worst.errorMeters * 1000 > requireMm + 1e-6)
    throw Error(
      `Path on ${id} missed at frame ${worst.frame} by ${round(worst.errorMeters * 1000)} mm. Check IK reach or move the body.`,
    );
  return {
    control: id,
    start,
    end,
    keys: edits.length,
    peakErrorMm: round(worst.errorMeters * 1000),
    peakAngleDeg: round(angle),
    worst,
  };
}

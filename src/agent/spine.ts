import { Euler, MathUtils, Quaternion } from 'three';
import { sample, type Q4 } from '../core/model';
import type { MannyRig } from '../scene/rig';
import { orientation, round } from './contactGeometry';
import { angularResponse } from './physics';
import { supportForEdit } from './strideBalance';
import { range, shape } from './physicalModel';
import { checkFrame, type Clip, type PoseSampler } from './poseSampler';
import { bake, smooth, type Write } from './worldTracks';

const controls = ['spine_01', 'spine_02', 'chest', 'spine_04', 'spine_05'] as const;
const bones = ['spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05'] as const;
export const spineChain = controls.map((control, i) => ({ control, bone: bones[i] }));
const bind = (rig: MannyRig, name: string) => orientation(rig.rest.get(name)!.world);
function angles(q: Quaternion) {
  const r = new Euler().setFromQuaternion(q, 'YXZ');
  return {
    flexionDeg: round(MathUtils.radToDeg(r.x)),
    twistDeg: round(MathUtils.radToDeg(r.y)),
    sideBendDeg: round(MathUtils.radToDeg(r.z)),
  };
}

/** Remove each joint's own bind basis before comparing orientations. Rigid
 * rotation of the whole character cancels, including rotations of the hips. */
export function inspectSpine(rig: MannyRig) {
  const delta = (name: string) =>
    orientation(rig.bones.get(name)!.matrixWorld).multiply(bind(rig, name).invert()).normalize();
  const pelvis = delta('pelvis');
  let parent = pelvis;
  const joints = bones.map((name, i) => {
    const current = delta(name);
    const relative = parent.clone().invert().multiply(current).normalize();
    const lengthMm = rig.bones.get(name)!.position.length() * 1000;
    const lengthChangeMm = lengthMm - rig.rest.get(name)!.p.length() * 1000;
    parent = current;
    return {
      bone: name,
      control: controls[i],
      ...angles(relative),
      lengthMm: round(lengthMm),
      lengthChangeMm: round(lengthChangeMm),
    };
  });
  return { pelvisToChest: angles(pelvis.clone().invert().multiply(parent).normalize()), joints };
}

interface SpinePoint {
  frame: number;
  flexionDeg?: number;
  twistDeg?: number;
  sideBendDeg?: number;
}
export interface SpineOptions {
  preserveSupport?: boolean;
  points: SpinePoint[];
  weights?: number[];
  additive?: boolean;
  responseHz?: number;
  dampingRatio?: number;
}

/** Distribute a rotation across five FK controls in a common bind frame.
 * In additive mode conjugating by each original parent prefix means edits to
 * a bent spine compose to the requested offset, even across different axes. */
export function sculptSpine(sampler: PoseSampler, clip: Clip, options: SpineOptions) {
  const {
    points,
    weights = [0.17, 0.23, 0.24, 0.21, 0.15],
    additive = false,
    responseHz,
    dampingRatio = 0.78,
  } = options;
  const p = clip.project;
  if (!Array.isArray(points) || points.length === 0 || points.length > p.end + 1)
    throw Error('Supply ordered spine points.');
  if (
    !Array.isArray(weights) ||
    weights.length !== 5 ||
    !weights.every((n) => Number.isFinite(n) && n >= 0 && n <= 1e6) ||
    !weights.some((n) => n > 0)
  )
    throw Error('Use five nonnegative spine weights with a positive total.');
  if (typeof additive !== 'boolean') throw Error('Expected a boolean additive flag.');
  if (responseHz !== undefined) range(responseHz, 'responseHz', 0.1, 30);
  if (responseHz === undefined && options.dampingRatio !== undefined)
    throw Error('Use dampingRatio with responseHz.');
  range(dampingRatio, 'dampingRatio', 0.1, 4);
  const targets = points.map((pt, i) => {
    shape(pt, ['frame', 'flexionDeg', 'twistDeg', 'sideBendDeg']);
    checkFrame(p, pt.frame);
    if (!Number.isInteger(pt.frame) || (i && pt.frame <= points[i - 1].frame))
      throw Error('Order spine points by increasing integer frame.');
    const axis = (v: number | undefined) =>
      MathUtils.degToRad(v === undefined ? 0 : range(v, 'spine angle', -180, 180));
    return new Quaternion().setFromEuler(
      new Euler(axis(pt.flexionDeg), axis(pt.twistDeg), axis(pt.sideBendDeg), 'YXZ'),
    );
  });
  const from = points[0].frame,
    to = points.at(-1)!.frame;
  const substeps = p.physicalModel?.substeps ?? 2;
  if (![1, 2, 3, 4].includes(substeps)) throw Error('Invalid spine sampling.');
  const grid = substeps > 2 ? substeps : 1;
  const time = (i: number) => (from * grid + i) / grid;
  let j = 0;
  const rotations = Array.from({ length: (to - from) * grid + 1 }, (_, i) => {
    const f = time(i);
    while (j + 1 < points.length && points[j + 1].frame <= f) j++;
    if (j === points.length - 1) return targets[j].clone();
    const t = (f - points[j].frame) / (points[j + 1].frame - points[j].frame);
    return targets[j].clone().slerp(targets[j + 1], smooth(t));
  });
  const total = weights.reduce((x, y) => x + y, 0);
  const refit = supportForEdit(sampler, clip, options.preserveSupport);
  sampler.solve(clip, from);
  const basis = bones.map((name) => bind(sampler.rig, name));
  const curves = weights.map((w, i) => {
    const sub = rotations.map((q) => new Quaternion().slerp(q, w / total));
    return responseHz === undefined
      ? sub
      : angularResponse(sub, p.fps * grid, responseHz * (1 - 0.085 * i), dampingRatio, 0.025);
  });
  const edits: Write[] = [];
  for (let k = 0; k < rotations.length; k++) {
    const frame = time(k);
    const prefix = new Quaternion();
    controls.forEach((id, i) => {
      const before = new Quaternion(...sample(p.tracks[id], frame).q).normalize();
      const b = basis[i],
        q = curves[i][k];
      const change = prefix.clone().invert().multiply(q).multiply(prefix);
      const local = b.clone().invert().multiply(change).multiply(b);
      if (additive) {
        local.multiply(before);
        prefix.multiply(b).multiply(before).multiply(b.clone().invert()).normalize();
      }
      const values = local.normalize().toArray();
      edits.push({
        frame,
        id,
        patch: { q: local.dot(before) < 0 ? (values.map((x) => -x) as Q4) : values },
      });
    });
  }
  const written = bake(p, edits, 'bezier', grid);
  const support = refit?.();
  if (support) written.push('hips');
  const measured = points.map(({ frame }) => {
    sampler.solve(clip, frame);
    return { frame, ...inspectSpine(sampler.rig) };
  });
  return { controls: written, from, to, additive, measured, ...(support ? { support } : {}) };
}

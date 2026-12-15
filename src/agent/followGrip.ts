import { MathUtils, Quaternion, Vector3 } from 'three';
import { sample, type ControlId } from '../core/model';
import { armAim } from './armAim';
import { orientation, round } from './contactGeometry';
import { blendElbow } from './gesture';
import { keyControl } from './keys';
import type { Settings, Side } from './physicalModel';
import { hinge } from './physics';
import type { PoseSampler, Clip } from './poseSampler';
import type { supportForEdit } from './strideBalance';
import { bake, directTrack, smooth, type Write } from './worldTracks';

const ease = (x: number) => smooth(MathUtils.clamp(x, 0, 1));
// Unwind the fingers in sequence as the hand passes through
// release. The thumb stays in opposition until the bar is clear.
export function gripAtRelease(j: number, secondsBefore: number) {
  return j === 0 ? 1 : ease((0.096 + secondsBefore - 0.002 * j) / 0.142);
}
export const openCurl = 0.018;
export interface GripPath {
  side: Side;
  from: number;
  touch: number;
  release: number;
  to: number;
  offset: Vector3;
  grip: readonly number[];
  target: (frame: number) => { center: Vector3; world: Quaternion };
  protractDeg?: number;
  elbowOut?: number;
}

/** Follow the pose of a material grip, including motion through the instant
 * of release. Alternate a two-link arm solve with a whole-body pressure
 * fit. Each iteration starts from the original unoccupied arm curves. */
export function followGrip(
  sampler: PoseSampler,
  clip: Clip,
  path: GripPath,
  cfg: Settings,
  refit: NonNullable<ReturnType<typeof supportForEdit>>,
) {
  const { project: p } = clip,
    { rig } = sampler;
  const { from, to, side, touch, release, offset } = path;
  const s = Math.max(cfg.substeps, 2);
  const ids = ['shoulder', 'upperarm', 'forearm', 'wrist'].map(
    (k) => (k + '_' + side) as ControlId,
  );
  const hand = side === 'l' ? 'hand_l' : 'hand_r';
  const collar = 'clavicle_' + side;
  for (const id of ids) directTrack(p, id, from, to, false, s);
  directTrack(p, hand, from, to, true, s);
  const aim = armAim(rig, side);
  const inverse = orientation(rig.rest.get(collar)!.world).invert();
  const bend = hinge(rig, 'lowerarm_' + side).axis;
  const frames = Array.from({ length: (to - from) * s + 1 }, (_, i) => {
    const f = (from * s + i) / s;
    const approach = (f - from) / (touch - from);
    const exit = (to - f) / (to - release);
    const reach = approach / 0.675,
      relax = exit / 0.82;
    const blend = (a: number, b: number) =>
      ease((reach - a) / (1 - a)) * ease((relax - b) / (1 - b));
    const weights = [blend(0, 0.14), blend(0.1, 0.06), blend(0, 0), blend(0.095, 0)];
    const phase = MathUtils.clamp(Math.min(reach, relax), 0, 1);
    const fold = MathUtils.degToRad((f < touch ? 4 : 17) * Math.sin(Math.PI * phase) ** 2);
    const grip = sample(p.tracks[hand], f).grip.map((v, j) => {
      const t =
        j === 0
          ? ease((approach - 0.13) / 0.45) * ease((exit - 0.46) / 0.33)
          : ease((approach - 0.71 - 0.008 * j) / (0.29 - 0.008 * j)) *
            gripAtRelease(j, (release - f) / p.fps);
      const opening = blend(0.06, 0.03);
      return MathUtils.lerp(MathUtils.lerp(v, openCurl, opening), path.grip[j], t);
    });
    return {
      f,
      weights,
      fold,
      grip,
      original: ids.map((id) => new Quaternion(...sample(p.tracks[id], f).q)),
    };
  });
  let support,
    iterations = 0,
    peak = Infinity,
    at = touch;
  for (let pass = 0; pass < 6; pass++) {
    const edits: Write[] = [];
    for (const { f, weights, fold, original } of frames) {
      sampler.solve(clip, f);
      const basis = orientation(rig.bones.get(collar)!.matrixWorld)
        .multiply(new Quaternion(...sample(p.tracks[ids[0]], f).q).invert())
        .multiply(inverse)
        .normalize();
      const { center, world } = path.target(f);
      const forward = new Vector3(0, 0, 1).applyQuaternion(
        new Quaternion(...sample(p.tracks.root, f).q),
      );
      const q = aim('grip', basis, rig.position(collar), forward, center, 0, 0, {
        world,
        offset,
        protractDeg: path.protractDeg,
        elbowOut: path.elbowOut,
        softReachM: 0.055 * ease((f - release) / (p.fps * 0.125)),
      });
      for (const [j, id] of ids.entries()) {
        const value =
          j === 2
            ? blendElbow(original[j], q[j], weights[j])
            : original[j].clone().slerp(q[j], weights[j]);
        if (j === 2) value.premultiply(new Quaternion().setFromAxisAngle(bend, fold));
        edits.push({ id, frame: f, patch: { q: value.toArray() } });
      }
    }
    bake(p, edits, 'linear', s);
    if (!pass) for (const { f, grip } of frames) keyControl(p, hand, f, { grip });
    support = refit(cfg, side);
    iterations++;
    const previous = peak;
    peak = -1;
    for (let i = touch * s; i <= release * s; i++) {
      const f = i / s;
      sampler.solve(clip, f);
      const handPoint = offset.clone().applyMatrix4(rig.bones.get(hand)!.matrixWorld);
      const error = 1000 * handPoint.distanceTo(path.target(f).center);
      if (error > peak) {
        peak = error;
        at = f;
      }
    }
    if (peak < 0.075 || Math.abs(previous - peak) < 0.002) break;
  }
  return { iterations, peakMm: round(peak), frame: round(at), support };
}

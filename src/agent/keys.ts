import { Euler, MathUtils, Quaternion } from 'three';
import { canInsertCurveKey } from '../core/curveLocks';
import { channelsFor, ensureCurve, keyCurveFromPose, type Channel } from '../core/curves';
import { authorLayerPosition, editLayerAllowed, keyingFrame } from '../core/layers';
import {
  controlEnabled,
  sample,
  visibleControls,
  type ControlId,
  type Pose,
  type Project,
  type V3,
} from '../core/model';
import { checkFrame } from './poseSampler';

export function fields(
  value: unknown,
  allowed?: readonly string[],
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Expected a JSON object.');
  if (allowed)
    for (const name of Object.keys(value))
      if (!allowed.includes(name)) throw Error('Unknown field: ' + name);
}

export function requireControl(p: Project, name: string): ControlId {
  if (!visibleControls(p.editing, p).includes(name as ControlId))
    throw Error('Unknown or unavailable control: ' + name);
  return name as ControlId;
}

export function requireEditable(p: Project, id: ControlId, frame: number, gripOnly = false) {
  requireControl(p, id);
  checkFrame(p, frame);
  if (!editLayerAllowed(p, id)) throw Error(id + ' is driven or excluded on this layer.');
  if (keyingFrame(p, frame) !== frame)
    throw Error('Static and pose layers only accept keys at frame 0.');
  if (!gripOnly && !controlEnabled(p, id, frame))
    throw Error(id + ' is inactive in the current limb mode.');
}

export type KeyPatch = Partial<Pick<Pose, 'p' | 'q' | 'grip' | 'fov'>> & { rotationDeg?: V3 };
export type Interpolation = 'linear' | 'step' | 'bezier';

export function validArray(value: unknown, length: number, max: number) {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((n) => Number.isFinite(n) && Math.abs(n) <= max)
  );
}

/** Key just the requested channels using the same curve, lock and modifier paths as the editor. */
export function keyControl(
  p: Project,
  id: ControlId,
  frame: number,
  patch: KeyPatch,
  interpolation?: Interpolation,
) {
  fields(patch, ['p', 'q', 'rotationDeg', 'grip', 'fov']);
  if (!Object.keys(patch).length) throw Error('Empty control edit: ' + id);
  requireEditable(
    p,
    id,
    frame,
    Object.keys(patch).every((k) => k === 'grip'),
  );
  const track = p.tracks[id];
  const value = sample(track, frame);
  const channels: Channel[] = [];
  if (patch.p !== undefined) {
    if (!validArray(patch.p, 3, 999999)) throw Error('Expected three finite position values.');
    value.p = [...patch.p];
    channels.push('px', 'py', 'pz');
  }
  if (patch.q !== undefined || patch.rotationDeg !== undefined) {
    if (patch.q !== undefined && patch.rotationDeg !== undefined)
      throw Error('Choose q or rotationDeg.');
    if (patch.rotationDeg !== undefined) {
      if (!validArray(patch.rotationDeg, 3, 1e6))
        throw Error('Expected three rotation angles in degrees.');
      const [x, y, z] = patch.rotationDeg.map(MathUtils.degToRad);
      value.q = new Quaternion()
        .setFromEuler(new Euler(x, y, z, track.rotationOrder ?? 'XYZ'))
        .toArray();
    } else {
      if (!validArray(patch.q, 4, 1.001) || Math.abs(Math.hypot(...patch.q!) - 1) > 0.001)
        throw Error('Expected a unit quaternion [x, y, z, w].');
      value.q = new Quaternion(...patch.q!).normalize().toArray();
    }
    channels.push(...channelsFor(id, track).filter((c) => /^[rq][xyzw]$/.test(c)));
  }
  if (patch.grip !== undefined) {
    if (!id.startsWith('hand_') || !validArray(patch.grip, 5, track.additive ? 2 : 1))
      throw Error('Grip requires five finger values on a hand.');
    value.grip = [...patch.grip];
    channels.push('thumb', 'index', 'middle', 'ring', 'pinky');
  }
  if (patch.fov !== undefined) {
    if (id !== 'camera' || !Number.isFinite(patch.fov) || patch.fov < 20 || patch.fov > 120)
      throw Error('Camera fov must be 20–120 degrees.');
    value.fov = patch.fov;
    channels.push('fov');
  }
  for (const c of channels)
    if (!canInsertCurveKey(track, c, frame)) throw Error('Key insertion locked: ' + id + '.' + c);
  if (patch.p) authorLayerPosition(p, id);
  for (const c of channels) if (!track.curves?.[c]) ensureCurve(track, c);
  keyCurveFromPose(track, frame, value, channels);
  if (interpolation)
    for (const c of channels) {
      const key = track.curves![c]!.keys.find((k) => k.frame === frame);
      if (key) key.interpolation = interpolation;
    }
  return channels;
}

import { Quaternion } from 'three';
import { canInsertCurveKey } from './curveLocks';
import { ensureCurve, keyCurveFromPose, type Channel } from './curves';
import { authorLayerPosition, editLayerAllowed, keyingFrame } from './layers';
import {
  controlEnabled,
  controlParent,
  rawForWorld,
  rootChild,
  sample,
  type ControlId,
  type Pose,
  type Project,
  type Track,
} from './model';

type Poses = Partial<Record<ControlId, Pose>>;
const position = ['px', 'py', 'pz'] as const;
const rotation = (track: Track): Channel[] =>
  track.rotationMode === 'quaternion' ? ['qx', 'qy', 'qz', 'qw'] : ['rx', 'ry', 'rz'];
const rotated = (a: Pose, b: Pose) => new Quaternion(...a.q).angleTo(new Quaternion(...b.q)) > 1e-7;

/** Convert the solved controls back into active-layer inputs, parents first.
 * Each pointer sample starts at the original pose, never the previous solve. */
export function linkedPoseDrafts(
  project: Project,
  frame: number,
  initial: Poses,
  targets: Poses,
  driver: ControlId,
): Poses {
  const at = keyingFrame(project, frame);
  const editable = (id: ControlId) =>
    editLayerAllowed(project, id) && controlEnabled(project, id, frame);
  if (!targets[driver] || !editable(driver)) return {};

  const depth = (id: ControlId): number => {
    if (id === 'root') return 0;
    const parent = controlParent(project, id, frame);
    return parent === 'world' ? 1 : 1 + depth(parent);
  };
  const ids = Object.keys(targets) as ControlId[];
  const inputs = { ...initial };
  const changed: Poses = {};
  for (const id of ids.sort((a, b) => depth(a) - depth(b))) {
    const target = targets[id];
    if (!target || !editable(id)) continue;
    const track = project.tracks[id];
    // Most torso controls are already in native offset space. Avoid evaluating
    // the entire skeleton once per vertebra for a simple, unlayered rig.
    const raw =
      !project.layers &&
      !project.bodyBase &&
      !rootChild(id) &&
      !track.basis &&
      !track.spaces.length &&
      !track.cameraSpace
        ? target
        : rawForWorld(project, id, frame, target, inputs);
    if (
      !raw.p.every(Number.isFinite) ||
      !raw.q.every(Number.isFinite) ||
      Math.hypot(...raw.q) < 1e-8
    )
      return {};
    const prior = initial[id] ?? sample(track, at);
    const value: Pose = { ...prior, p: [...prior.p] };
    let blocked = false;
    for (const [i, channel] of position.entries()) {
      if (Math.abs(raw.p[i] - prior.p[i]) <= 1e-8) continue;
      if (canInsertCurveKey(track, channel, at)) value.p[i] = raw.p[i];
      else blocked = true;
    }
    // A rotation is solved as one orientation. Never normalize a partly
    // writable quaternion into a different rotation during playback.
    if (rotated(prior, raw)) {
      if (rotation(track).every((c) => canInsertCurveKey(track, c, at))) value.q = [...raw.q];
      else blocked = true;
    }
    if (blocked && id === driver) return {};
    const moved = value.p.some((v, i) => v !== prior.p[i]);
    if (!moved && value.q === prior.q) continue;
    if (moved && raw.layerPosition) value.layerPosition = true;
    inputs[id] = changed[id] = value;
  }
  return changed;
}

/** Insert only the channels used by the solve. Grip, lens, blend weights and
 * unrelated motion curves on the same track retain their keys and handles. */
export function keyLinkedControl(project: Project, id: ControlId, at: number, value: Pose) {
  const track = project.tracks[id];
  const prior = sample(track, at);
  const channels: Channel[] = position.filter((_, i) => Math.abs(value.p[i] - prior.p[i]) > 1e-8);
  if (channels.length && value.layerPosition) authorLayerPosition(project, id);
  if (rotated(prior, value)) channels.push(...rotation(track));
  for (const c of channels) if (!track.curves?.[c]) ensureCurve(track, c);
  keyCurveFromPose(track, at, value, channels);
}

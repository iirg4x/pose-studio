import { Quaternion, Vector3 } from 'three';
import { isRotationControl } from '../core/controls';
import { curveKeyLocked } from '../core/curveLocks';
import { ensureCurve, keyCurveFromPose, validateCurves } from '../core/curves';
import type { Channel } from '../core/curves';
import { motionProgress } from '../core/interpolation';
import { activeAnimationLayer, editLayerAllowed } from '../core/layers';
import { controlEnabled, controlParent, evaluate, rawForWorld, sample } from '../core/model';
import type { ControlId, Pose, Project, Track, V3 } from '../core/model';
import { copyPoseTracks } from '../core/poseEdits';
import type { StudioStore } from '../core/store';
import { trackFrames } from '../core/timelineKeys';
import { learnPoses } from './poseLearning';

export type NativeAssistMode = 'predict' | 'arc' | 'spring';

const position: Channel[] = ['px', 'py', 'pz'];
const rotation = (track: Track): Channel[] =>
  track.rotationMode === 'quaternion' ? ['qx', 'qy', 'qz', 'qw'] : ['rx', 'ry', 'rz'];

// Explicit curves supersede the pose keys for their channels. Don't train on
// markers from other channels (e.g. grip, lens or layer weight).
function examples(track: Track, channels: Channel[]) {
  const frames = new Set<number>();
  for (const c of channels)
    for (const key of track.curves?.[c]?.keys ?? track.keys) frames.add(key.frame);
  return [...frames].sort((a, b) => a - b);
}

function writable(track: Track, channels: Channel[], frame: number) {
  return channels.every((c) => {
    const loop = track.curves?.[c]?.loop;
    return !curveKeyLocked(track, c) && (!loop || (frame > loop.start && frame < loop.end));
  });
}

function insert(track: Track, frame: number, value: Pose, channels: Channel[]) {
  if (!value.p.every(Number.isFinite) || !value.q.every(Number.isFinite)) return false;
  for (const c of channels) if (!track.curves?.[c]) ensureCurve(track, c);
  keyCurveFromPose(track, frame, value, channels);
  return true;
}

// Treat each transform as an independent root. This reuses the rig editor's
// local velocity fit without introducing fake parent/length constraints.
function predictVector(track: Track, channels: Channel[], frame: number, read: (pose: Pose) => V3) {
  if (!writable(track, channels, frame)) return;
  const frames = examples(track, channels);
  if (frames.length < 2) return;
  // Only the four samples on either side influence this Hermite segment.
  const right = frames.findIndex((f) => f > frame);
  const pivot = right < 0 ? frames.length : right;
  const keys = frames.slice(Math.max(0, pivot - 4), pivot + 4).map((f) => ({
    frame: f,
    positions: [read(sample(track, f))],
  }));
  const model = learnPoses([{ name: 'Control', parent: -1, position: keys[0].positions[0] }], keys);
  return model?.predict(frame, [], 1)[0];
}

function predict(source: Track, target: Track, id: ControlId, frame: number, strength: number) {
  if (trackFrames(source).some((f) => Math.abs(f - frame) < 1e-7)) return false;
  const pose = sample(source, frame);
  const channels: Channel[] = [];
  if (!isRotationControl(id)) {
    const point = predictVector(source, position, frame, (p) => p.p);
    if (point) {
      pose.p = new Vector3(...pose.p).lerp(new Vector3(...point), strength).toArray();
      channels.push(...position);
    }
  }
  // Fit the shortest rotation vectors around the playhead orientation. A
  // quaternion sign flip or a ±180° Euler wrap must not reverse the gesture.
  const reference = new Quaternion(...pose.q),
    inverse = reference.clone().invert();
  const axes = rotation(source);
  const predicted = predictVector(source, axes, frame, (p) => {
    const q = new Quaternion(...p.q).premultiply(inverse);
    const axis = new Vector3(q.x, q.y, q.z);
    const angle = 2 * Math.atan2(axis.length(), Math.abs(q.w));
    return axis.setLength(q.w < 0 ? -angle : angle).toArray();
  });
  if (predicted) {
    const axis = new Vector3(...predicted);
    const angle = axis.length() * strength;
    if (angle > 1e-9)
      reference.multiply(new Quaternion().setFromAxisAngle(axis.normalize(), angle));
    pose.q = reference.normalize().toArray();
    channels.push(...axes);
  }
  return !!channels.length && insert(target, frame, pose, channels);
}

function gap(frames: number[], frame: number) {
  const right = frames.findIndex((f) => f > frame);
  if (right > 0 && frames[right] - frames[right - 1] > 1) return [frames[right - 1], frames[right]];
  // At the last key (or if the next key is adjacent) use the preceding span.
  const i = frames.indexOf(frame);
  if (i > 0 && frame - frames[i - 1] > 1) return [frames[i - 1], frame];
}

type WorldAt = (frame: number) => ReturnType<typeof evaluate>;
function bake(
  source: Project,
  next: Project,
  id: ControlId,
  frame: number,
  mode: 'arc' | 'spring',
  strength: number,
  world: WorldAt,
) {
  const track = source.tracks[id];
  if (isRotationControl(id) || position.some((c) => curveKeyLocked(track, c))) return 0;
  const span = gap(examples(track, position), frame);
  if (!span) return 0;
  const [a, b] = span;
  const start = new Vector3(...world(a)[id].p),
    finish = new Vector3(...world(b)[id].p);
  if (mode === 'spring' && start.distanceToSquared(finish) < 1e-14) return 0;
  const occupied = trackFrames(track);
  const duration = (b - a) / source.fps;
  // Keep even long spans editable. Include the exact playhead between keys.
  const intervals = Math.min(48, Math.ceil(b - a));
  const frames = new Set<number>();
  for (let i = 1; i < intervals; i++) frames.add(Math.round(a + ((b - a) * i) / intervals));
  if (frame > a && frame < b) frames.add(frame);
  let count = 0;
  for (const f of frames) {
    if (
      f <= a ||
      f >= b ||
      f > source.end ||
      occupied.some((key) => Math.abs(key - f) < 1e-7) ||
      !writable(track, position, f) ||
      !controlEnabled(source, id, f)
    )
      continue;
    const t = (f - a) / (b - a),
      original = world(f)[id];
    const point = start
      .clone()
      .lerp(finish, mode === 'spring' ? motionProgress('spring', t, track) : t);
    if (mode === 'arc') point.y += 0.5 * 9.81 * duration ** 2 * t * (1 - t);
    const desired = { ...original, p: new Vector3(...original.p).lerp(point, strength).toArray() };
    const raw = rawForWorld(next, id, f, desired);
    if (insert(next.tracks[id], f, raw, position)) count++;
  }
  return count;
}

// Resolve selected parent controls first, so a selected child's world-space
// trajectory is converted against the parent's newly generated movement.
function depth(project: Project, id: ControlId, frame: number) {
  const seen = new Set<ControlId>();
  while (id !== 'root' && !seen.has(id)) {
    seen.add(id);
    const parent = controlParent(project, id, frame);
    if (parent === 'world') break;
    id = parent;
  }
  return seen.size;
}

export function applyNativeAssist(
  studio: StudioStore,
  mode: NativeAssistMode,
  strength = 1,
): boolean {
  const { project, frame, playing, interacting, drafts, revision } = studio.state;
  const fail = (message: string) => {
    studio.patch({ message });
    return false;
  };
  if (!project || interacting || playing)
    return fail('Pause playback and finish the current edit first.');
  if (!Number.isFinite(strength) || strength <= 0)
    return fail('Increase the assist strength first.');
  strength = Math.min(1, strength);
  const layer = activeAnimationLayer(project);
  if (
    layer?.enabled === false ||
    layer?.static ||
    layer?.kind === 'pose' ||
    !editLayerAllowed(project)
  )
    return fail('Choose an editable animation layer first.');
  const ids = [...new Set(studio.selectedControls())].filter(
    (id) => !drafts[id] && editLayerAllowed(project, id) && !project.tracks[id].keyLock,
  );
  if (!ids.length) return fail('Select an unlocked control and key any pending edits first.');
  const next = copyPoseTracks(project, ids);
  const cache = new Map<number, ReturnType<typeof evaluate>>();
  const world: WorldAt = (f) => {
    let pose = cache.get(f);
    if (!pose) cache.set(f, (pose = evaluate(project, f)));
    return pose;
  };
  let controls = 0,
    total = 0;
  try {
    if (mode !== 'predict') ids.sort((a, b) => depth(project, a, frame) - depth(project, b, frame));
    for (const id of ids) {
      const count =
        mode === 'predict'
          ? Number(predict(project.tracks[id], next.tracks[id], id, frame, strength))
          : bake(project, next, id, frame, mode, strength, world);
      if (count) {
        validateCurves(next.tracks[id]);
        controls++;
        total += count;
      }
    }
  } catch (error) {
    return fail(
      error instanceof Error ? error.message : 'Unable to calculate motion for this selection.',
    );
  }
  if (!total)
    return fail(
      mode === 'predict'
        ? 'Choose an empty frame on a control with two different unlocked poses.'
        : 'Choose a gap between unlocked position keys on a moving control.',
    );
  const label = { predict: 'Prediction', arc: 'Gravity arc', spring: 'Spring' }[mode];
  studio.commit(
    next,
    `${label} added ${total} key${total === 1 ? '' : 's'} on ${controls} control${controls === 1 ? '' : 's'}.`,
  );
  return studio.state.revision !== revision;
}

import { curveKeyLocked } from './curveLocks';
import { explicitLoopCurve, channelsFor, readCurve } from './curves';
import type { CurveKey } from './curves';
import { DEFAULT_ELASTIC } from './interpolation';
import { activeAnimationLayer, editLayerAllowed } from './layers';
import { clone, validateProject } from './model';
import type { ControlId, Key, Project, Track } from './model';
import { trackFrames, validKeys } from './timelineKeys';
import type { TimelineKey } from './timelineKeys';

export type TimingEdit =
  | { kind: 'nudge' | 'stagger'; frames: number }
  | { kind: 'scale'; factor: number }
  | { kind: 'duplicate' };

type Times = Map<number, number>;

// Freeze the source times before moving anything. A destination may be another
// selected key's original frame, but never a stationary key on the same track.
function plan(keys: TimelineKey[], edit: TimingEdit, playhead: number) {
  if (!keys.length) throw Error('Select keys to retime.');
  if (edit.kind === 'scale' && (!Number.isFinite(edit.factor) || edit.factor <= 0))
    throw Error('Choose a positive duration.');
  if ('frames' in edit && !Number.isInteger(edit.frames)) throw Error('Use a whole frame offset.');
  const first = keys.reduce((min, k) => Math.min(min, k.frame), Infinity);
  // A mixed selection needs one shared time mapping. Rounding only the
  // integral markers can otherwise move them past a neighbouring subframe.
  const snap = edit.kind === 'scale' && keys.every((k) => Number.isInteger(k.frame));
  const tracks = new Map<ControlId, Times>();
  const offsets = new Map<ControlId, number>();
  let end = 0,
    changed = false;
  const selection = keys.map(({ id, frame }) => {
    let times = tracks.get(id);
    if (!times) {
      offsets.set(id, tracks.size);
      tracks.set(id, (times = new Map()));
    }
    let target: number;
    switch (edit.kind) {
      case 'duplicate':
        target = playhead + (frame - first);
        break;
      case 'nudge':
        target = frame + edit.frames;
        break;
      case 'stagger':
        target = frame + offsets.get(id)! * edit.frames;
        break;
      case 'scale': {
        const span = (frame - first) * edit.factor;
        target = first + (snap ? Math.round(span) : span);
        break;
      }
    }
    if (!Number.isFinite(target) || target < 0 || target > 2400)
      throw Error('Keep all keys between frames 0 and 2400.');
    changed ||= target !== frame;
    end = Math.max(end, Math.ceil(target));
    times.set(frame, target);
    return { id, frame: target };
  });
  if (edit.kind === 'stagger' && tracks.size < 2)
    throw Error('Select keys on at least two controls.');
  if (!changed)
    throw Error(
      edit.kind === 'duplicate'
        ? 'Move the playhead to an empty frame.'
        : 'This timing would leave the keys unchanged.',
    );
  return { tracks, selection, end };
}

// Handle X coordinates and Elastic periods are expressed in frames. A stretch
// only changes the side of each key belonging to a fully selected segment.
function stretchSegments(keys: (Key | CurveKey)[], times: Times, track?: Track) {
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1],
      b = keys[i],
      start = times.get(a.frame),
      end = times.get(b.frame);
    if (start === undefined || end === undefined) continue;
    const ratio = (end - start) / (b.frame - a.frame);
    if ('right' in a && a.right) a.right = [a.right[0] * ratio, a.right[1]];
    if ('left' in b && b.left) b.left = [b.left[0] * ratio, b.left[1]];
    if ((a.interpolation ?? track?.interpolation) === 'elastic') {
      const settings = a.elastic ?? track?.elastic ?? DEFAULT_ELASTIC;
      a.elastic = { ...settings, period: settings.period * ratio };
    }
  }
}

function editTrack(id: ControlId, track: Track, times: Times, edit: TimingEdit) {
  const duplicate = edit.kind === 'duplicate';
  // Insertion locks permit timing changes, but never adding a second copy.
  if (
    duplicate &&
    (track.keyLock ||
      channelsFor(id, track).some(
        (channel) =>
          curveKeyLocked(track, channel) &&
          readCurve(track, channel).keys.some((key) => times.has(key.frame)),
      ))
  )
    throw Error('New keys are locked. Unlock the control or curve before duplicating.');
  const occupied = new Set(trackFrames(track));
  if (!duplicate) for (const frame of times.keys()) occupied.delete(frame);
  for (const target of times.values()) {
    if (occupied.has(target))
      throw Error('Keys would overlap at frame ' + target + '. Choose a different timing.');
    occupied.add(target);
  }

  // The track belongs to the new document. Only duplicates need their own
  // independent key data. No dense resampling or implicit channel creation.
  function remap<T extends { frame: number }>(keys: T[], source = keys) {
    if (duplicate) {
      for (const key of source.slice()) {
        const frame = times.get(key.frame);
        if (frame !== undefined) keys.push({ ...clone(key), frame });
      }
    } else {
      for (const key of keys) key.frame = times.get(key.frame) ?? key.frame;
    }
    keys.sort((a, b) => a.frame - b.frame);
  }
  if (edit.kind === 'scale') stretchSegments(track.keys, times, track);
  remap(track.keys);
  remap(track.spaces);
  if (track.following) remap(track.following);
  for (const curve of Object.values(track.curves ?? {})) {
    if (!curve) continue;
    let source = curve.keys;
    if (
      curve.loop &&
      [curve.loop.start, curve.loop.end].some(
        (f) => times.has(f) && (duplicate || times.get(f) !== f),
      )
    ) {
      source = explicitLoopCurve(curve).keys;
      if (!duplicate) {
        curve.keys = source;
        delete curve.loop;
      }
    }
    if (edit.kind === 'scale') stretchSegments(curve.keys, times);
    remap(curve.keys, source);
  }
}

export function retimeTimelineKeys(
  project: Project,
  keys: TimelineKey[],
  edit: TimingEdit,
  playhead: number,
) {
  const layer = activeAnimationLayer(project);
  if (layer?.static || layer?.kind === 'pose')
    throw Error('Choose a keyed layer to retime animation.');
  const { tracks, selection, end } = plan(validKeys(project, keys), edit, playhead);
  for (const id of tracks.keys())
    if (!editLayerAllowed(project, id))
      throw Error('Select editable controls on the active layer.');
  const next = clone(project);
  for (const [id, times] of tracks) editTrack(id, next.tracks[id], times, edit);
  next.end = Math.max(end, next.end);
  return { project: validateProject(next, { takeOwnership: true }), selection };
}

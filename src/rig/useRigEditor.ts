import { useEffect, useMemo, useState } from 'react';
import { putPose, placeJoint } from './edits';
import { demoSession, type Session } from './files';
import { disposeMesh } from './meshIO';
import { useRigTask } from './jobs';
import { samplePose, solvePose } from './physics';
import type { Vec3 } from './types';
import type { RigDocument } from './rigProject';

type History = { past: RigDocument[]; future: RigDocument[] };
const empty: History = { past: [], future: [] };
export function useRigEditor(open: boolean) {
  const [session, setSession] = useState(demoSession),
    [history, setHistory] = useState(empty);
  const { doc, mesh } = session,
    { joints, keys, resolution, pins, end, settings } = doc;
  const [saved, markSaved] = useState(doc);
  const [selected, pick] = useState(0),
    [playhead, setFrame] = useState(0),
    [running, play] = useState(false);
  const [mode, setMode] = useState<'rig' | 'motion'>('motion');
  const [preview, setPreview] = useState<Vec3[]>();
  const [weights, setWeights] = useState(false);
  const id = Math.min(joints.length - 1, selected),
    frame = Math.min(playhead, end);
  const bindingTask = useMemo(
    () => ({
      kind: 'bind' as const,
      positions: mesh.positions,
      triangles: mesh.triangles,
      joints,
      resolution,
    }),
    [mesh, joints, resolution],
  );
  const motionTask = useMemo(() => ({ kind: 'motion' as const, doc }), [doc]);
  const bound = useRigTask(open ? bindingTask : null, 60);
  const motion = useRigTask(open && mode === 'motion' ? motionTask : null, 30);
  const frames = motion?.value,
    binding = bound?.value;
  const ready = !!binding && !!frames,
    playing = running && open && ready;
  const points = useMemo(
    () =>
      preview ??
      (mode === 'rig'
        ? joints.map((j) => j.position)
        : (frames?.[frame] ?? samplePose(joints, keys, frame))),
    [preview, mode, joints, keys, frames, frame],
  );
  const dirty = doc !== saved;
  useEffect(
    () => () => {
      disposeMesh(mesh);
    },
    [mesh],
  );
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    if (!playing) return;
    let start = performance.now(),
      handle = 0;
    function tick(time: number) {
      const elapsed = Math.floor(((time - start) * settings.fps) / 1000);
      if (elapsed > 0) {
        setFrame((f) => (f + elapsed) % (end + 1));
        start += (elapsed * 1000) / settings.fps;
      }
      handle = requestAnimationFrame(tick);
    }
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [playing, end, settings.fps]);

  function stop() {
    play(false);
    setPreview(undefined);
  }
  function replace(next: Session) {
    stop();
    setSession(next);
    markSaved(next.doc);
    setHistory(empty);
    setWeights(false);
    pick(0);
    setFrame(0);
    setMode(next.doc.keys.length ? 'motion' : 'rig');
  }
  function apply(next: RigDocument, stack: History) {
    stop();
    setSession({ ...session, doc: next });
    setHistory(stack);
    setFrame(Math.min(frame, next.end));
    pick(Math.min(id, next.joints.length - 1));
  }
  function change(next: RigDocument) {
    if (doc !== next) apply(next, { past: [...history.past.slice(-49), doc], future: [] });
  }
  const { past, future } = history;
  function undo() {
    if (past.length) apply(past.at(-1)!, { past: past.slice(0, -1), future: [doc, ...future] });
  }
  function redo() {
    if (future.length) apply(future[0], { past: [...past, doc], future: future.slice(1) });
  }
  function select(i: number) {
    stop();
    pick(i);
  }
  function seek(n: number) {
    stop();
    setFrame(n);
  }
  function addPose(positions: Vec3[]) {
    change(putPose(doc, { frame, positions }));
  }
  function drag(index: number, start: Vec3[], target: Vec3, commit: boolean) {
    if (mode === 'rig') {
      if (commit) {
        setPreview(undefined);
        change(placeJoint(doc, index, target));
      } else setPreview(start.map((p, i) => (i === index ? target : p)));
    } else {
      const positions = solvePose(joints, start, index, target, pins);
      if (commit) addPose(positions);
      else setPreview(positions);
    }
  }
  function switchMode(next: typeof mode) {
    stop();
    setMode(next);
  }
  function toggle() {
    if (ready) {
      if (frame === end && !playing) setFrame(0);
      play(!playing);
    }
  }
  return {
    session,
    dirty,
    markSaved,
    frames,
    binding,
    history,
    mode,
    ready,
    stop,
    replace,
    change,
    undo,
    redo,
    toggle,
    error: bound?.error || motion?.error,
    status: !binding
      ? 'Binding voxel weights...'
      : mode === 'motion' && !frames
        ? 'Solving motion...'
        : '',
    stage: {
      mesh,
      points,
      selected: id,
      select,
      pins,
      weights: weights && mode === 'rig',
      binding,
      joints,
      floor: settings.ground,
      drag,
      cancel: stop,
      mode,
    },
    inspector: {
      doc,
      points,
      id,
      select,
      change,
      mode,
      switchMode,
      binding,
      weights,
      toggle: () => setWeights(!weights),
      move: (target: Vec3) => drag(id, points, target, true),
      create: (doc: RigDocument) => {
        change(doc);
        seek(0);
        play(true);
      },
    },
    timeline: {
      doc,
      frame,
      seek,
      playing,
      toggle,
      ready,
      keyPose: () => addPose(points),
      remove: () => change({ ...doc, keys: keys.filter((k) => k.frame !== frame) }),
    },
  };
}

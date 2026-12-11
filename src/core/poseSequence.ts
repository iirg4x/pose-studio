import type { ControlId, Project } from './model';
import { activeAnimationLayer, editLayerAllowed } from './layers';
import { applyPoses, type Poses, type PoseStamp } from './library';

export type Step = { pose: PoseStamp; frames: number };
export type Path = 'once' | 'loop' | 'return';
export function planSequence(start: number, steps: Step[], path: Path) {
  if (
    !Number.isInteger(start) ||
    start < 0 ||
    steps.some(
      (s, i) =>
        (path === 'loop' || i < steps.length - 1) && (!Number.isInteger(s.frames) || s.frames < 1),
    )
  )
    throw Error('Use whole frame intervals of at least 1.');
  let frame = start;
  const keys = steps.map(({ pose }, i) => {
    if (i) frame += steps[i - 1].frames;
    return { pose, frame };
  });
  if (steps.length > 1) {
    if (path === 'loop')
      keys.push({ pose: steps[0].pose, frame: (frame += steps[steps.length - 1].frames) });
    if (path === 'return')
      for (let i = steps.length - 2; i >= 0; i--)
        keys.push({ pose: steps[i].pose, frame: (frame += steps[i].frames) });
  }
  if (frame > 2400)
    throw Error('The sequence extends beyond frame 2400. Shorten the timing or start earlier.');
  return { keys, end: frame };
}

export function buildSequence(
  source: Project,
  selected: ControlId,
  start: number,
  steps: Step[],
  path: Path,
  drafts: Poses = {},
) {
  if (steps.length < 2) throw Error('Add at least two poses.');
  const { keys, end } = planSequence(start, steps, path);
  const layer = activeAnimationLayer(source);
  if (layer?.static || layer?.kind === 'pose' || !editLayerAllowed(source))
    throw Error('Choose an editable, keyed layer first.');
  const scope = steps[0].pose.scope;
  const filtered = keys.map(({ pose, frame }) => {
    if (pose.scope !== scope)
      throw Error('Use either rig poses or single-control poses in a sequence.');
    if (scope === 'rig' && pose.layer !== source.editing)
      throw Error('Choose poses for the current rig view.');
    if (scope === 'control') {
      if (!editLayerAllowed(source, selected)) throw Error('Select an editable control.');
      return { pose, frame };
    }
    const poses = Object.fromEntries(
      Object.entries(pose.poses).filter(([id]) => editLayerAllowed(source, id as ControlId)),
    );
    if (!Object.keys(poses).length) throw Error('No editable controls match this pose.');
    return { frame, pose: { ...pose, poses } };
  });
  const next = applyPoses(source, filtered, selected, drafts);
  next.end = Math.max(end, next.end);
  if (path !== 'once') next.loop = { enabled: true, start, end };
  return next;
}

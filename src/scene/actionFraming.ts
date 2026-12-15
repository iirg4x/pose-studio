import { Vector3, type PerspectiveCamera } from 'three';
import type { Project } from '../core/model';
import { focusControls } from './viewportNavigation';

/** Only generated body scenes with their matching, embedded props.
 * A key stays constant across playback, pose edits and undoing a key. */
export function actionView(project?: Project | null) {
  if (project?.editing !== 'body' || !project.props) return;
  const { door, staircase } = project.physicalModel ?? {};
  if (
    door &&
    project.props['prop:door_leaf'] &&
    project.props['prop:door_frame'] &&
    project.props['prop:door_lever'] &&
    (door.side === 'l' || door.side === 'r') &&
    Number.isFinite(door.widthM) &&
    door.widthM >= 0.5 &&
    door.widthM <= 1.6
  )
    return door.side;
  if (
    staircase?.prop === 'prop:staircase' &&
    project.props['prop:staircase'] &&
    Number.isInteger(staircase.count) &&
    staircase.count > 0 &&
    staircase.count <= 24 &&
    [staircase.riseM, staircase.runM, staircase.widthM, staircase.startZ, staircase.landingM].every(
      (v) => Number.isFinite(v) && v > 0 && v < 10,
    )
  )
    return 'stairs';
}

/** Set the ordinary orbit camera once. A frame on the far side of a
 * closed door, or a view looking down a flight, can hide the actor.
 * Include the end of travel as well as the initial standing pose.
 * Authored camera keys, player view and recording timing stay intact. */
export function frameAction(
  project: Project | null | undefined,
  camera: PerspectiveCamera,
  orbit: { target: Vector3; minDistance: number; maxDistance: number },
) {
  const kind = actionView(project);
  if (!kind || !project?.physicalModel) return false;
  const model = project.physicalModel;
  const y = Number.isFinite(model.floorY) ? model.floorY! : 0;
  const points: Vector3[] = [];
  function bounds(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
    for (const x of [x0, x1])
      for (const h of [y0, y1]) for (const z of [z0, z1]) points.push(new Vector3(x, y + h, z));
  }
  if (kind === 'stairs') {
    const s = model.staircase!;
    const width = Math.min(5, Math.max(0.3, s.widthM / 2));
    const height = Math.min(12, Math.max(0, s.riseM * s.count));
    const last = Math.min(49, Math.max(0.15, s.startZ + (s.count - 1) * s.runM));
    const end = last + Math.min(2, Math.max(0.2, s.landingM));
    bounds(-0.42, 0.42, 0, 1.91, -0.26, 0.27);
    bounds(-width, width, 0, s.riseM, s.startZ, s.startZ);
    bounds(-width, width, 0, height, last, end);
    bounds(-0.42, 0.42, height, height + 1.91, last, last + 0.52);
    camera.position.set(-1, 0.28, -0.4);
  } else {
    const side = kind === 'r' ? -1 : 1;
    const width = model.door!.widthM;
    const hinge = -side * (width - 0.4);
    bounds(-0.4, 0.4, 0, 1.91, -0.24, 0.38);
    bounds(-0.55, 0.55, 0, 1.91, 1.05, 1.93);
    bounds(hinge - 0.095 * side, 0.5 * side, 0, 2.18, 0.41, 0.59);
    bounds(hinge - 0.125, hinge + 0.125, 0, 2.1, 0.5, 0.5 + width);
    camera.position.set(0.63 * side, 0.22, -1);
  }
  camera.lookAt(0, 0, 0);
  const fit = { target: orbit.target, minDistance: orbit.minDistance, maxDistance: 60 };
  focusControls(camera, fit, points);
  orbit.maxDistance = Math.max(8, 1.15 * camera.position.distanceTo(orbit.target));
  return true;
}

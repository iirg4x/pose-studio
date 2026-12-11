import { Vector3, type PerspectiveCamera } from 'three';
import { limbMode, type ControlId, type Project } from '../core/model';
import type { MannyRig } from './rig';

// Use the projected segment across the palm or sole, not the silhouette of a
// wire controller. Picking stays independent of the mesh's triangle count.
export function pickBodyHandle(
  project: Project,
  frame: number,
  rig: MannyRig,
  camera: PerspectiveCamera,
  width: number,
  height: number,
  x: number,
  y: number,
  visible: (id: ControlId) => boolean,
  touch = false,
) {
  if (!width || !height || project.editing !== 'body') return;
  const a = new Vector3(),
    b = new Vector3();
  const projectPoint = (v: Vector3) => {
    v.project(camera);
    v.x = ((1 + v.x) * width) / 2;
    v.y = ((1 - v.y) * height) / 2;
    return v;
  };
  let best: { id: ControlId; distance: number; depth: number } | undefined;
  const test = (id: ControlId, start: string, end: string, radius: number) => {
    const joint = rig.bones.get(start);
    if (!joint) return;
    const other = rig.bones.get(end) ?? joint;
    a.setFromMatrixPosition(joint.matrixWorld);
    const depth = -b.copy(a).applyMatrix4(camera.matrixWorldInverse).z;
    if (depth <= camera.near || depth > camera.far) return;
    projectPoint(a);
    projectPoint(b.setFromMatrixPosition(other.matrixWorld));
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const t = Math.max(
      0,
      Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    const distance = Math.hypot(x - a.x - dx * t, y - a.y - dy * t);
    const tolerance = Math.max(
      touch ? 22 : 10,
      (radius * height * camera.projectionMatrix.elements[5]) / (2 * depth),
    );
    if (distance > tolerance || !visible(id)) return;
    if (
      !best ||
      distance < best.distance - 1 ||
      (Math.abs(distance - best.distance) <= 1 && depth < best.depth)
    )
      best = { id, distance, depth };
  };
  for (const side of ['l', 'r'] as const) {
    const arm = limbMode(project, `arm_${side}`, frame);
    const leg = limbMode(project, `leg_${side}`, frame);
    test(
      arm === 'fk' ? `wrist_${side}` : `hand_${side}`,
      `hand_${side}`,
      `middle_02_${side}`,
      0.06,
    );
    test(leg === 'fk' ? `ankle_${side}` : `foot_${side}`, `foot_${side}`, `ball_${side}`, 0.065);
  }
  test('hips', 'pelvis', 'pelvis', 0.105);
  return best;
}

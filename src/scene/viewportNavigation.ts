import { Box3, MathUtils, Vector3, type PerspectiveCamera } from 'three';

type Orbit = { target: Vector3; minDistance: number; maxDistance: number };
export interface Pinch {
  x: number;
  y: number;
  dx: number;
  dy: number;
  scale: number;
}

/** Keep the horizontal field of view usable when a side drawer narrows
 * the touch canvas. The camera pose and the authored player view stay fixed. */
export function touchViewScale(width: number, height: number) {
  const zoom = Math.min(1, width / Math.max(1, height) / 0.58);
  // TransformControls scales against viewport height. Bound the on-screen
  // handle length on tall tablets, including when the drawer is animating.
  const gizmo = 1.15 * zoom * Math.min(1, 700 / Math.max(1, height));
  return { zoom, gizmo };
}

function unitsPerPixel(camera: PerspectiveCamera, distance: number, height: number) {
  return (
    (2 * distance * Math.tan(MathUtils.degToRad(camera.getEffectiveFOV()) / 2)) /
    Math.max(1, height)
  );
}

// The point under the previous finger midpoint must project to the new midpoint.
// Measure both projections on the plane through the orbit target. Clamping the
// actual distance first also keeps panning stable at either zoom limit.
export function pinchView(
  camera: PerspectiveCamera,
  orbit: Orbit,
  width: number,
  height: number,
  pinch: Pinch,
) {
  const offset = camera.position.clone().sub(orbit.target);
  const oldDistance = offset.length();
  const distance = MathUtils.clamp(oldDistance * pinch.scale, orbit.minDistance, orbit.maxDistance);
  const oldUnits = unitsPerPixel(camera, oldDistance, height);
  const deltaUnits = oldUnits - unitsPerPixel(camera, distance, height);
  const shift = new Vector3(
    (pinch.x - width / 2) * deltaUnits - pinch.dx * oldUnits,
    (height / 2 - pinch.y) * deltaUnits + pinch.dy * oldUnits,
    0,
  ).applyQuaternion(camera.quaternion);
  orbit.target.add(shift);
  camera.position.copy(orbit.target).add(offset.setLength(distance));
}

// Compute the required depth per point in the existing camera orientation.
// A fixed distance or a vertical FOV alone clips wide selections on phones.
export function focusControls(camera: PerspectiveCamera, orbit: Orbit, points: Vector3[]) {
  if (!points.length) return;
  const center = new Box3().setFromPoints(points).getCenter(new Vector3());
  const inverse = camera.quaternion.clone().invert();
  const halfHeight = Math.tan(MathUtils.degToRad(camera.getEffectiveFOV()) / 2);
  const halfWidth = halfHeight * camera.aspect;
  const margin = 0.08;
  let distance = 0.8;
  for (const point of points) {
    const { x, y, z } = point.clone().sub(center).applyQuaternion(inverse);
    distance = Math.max(
      distance,
      z + 1.12 * Math.max((Math.abs(x) + margin) / halfWidth, (Math.abs(y) + margin) / halfHeight),
    );
  }
  orbit.target.copy(center);
  camera.position
    .set(0, 0, MathUtils.clamp(distance, orbit.minDistance, orbit.maxDistance))
    .applyQuaternion(camera.quaternion)
    .add(center);
}

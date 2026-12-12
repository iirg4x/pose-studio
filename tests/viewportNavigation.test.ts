import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { focusControls, pinchView, touchViewScale } from '../src/scene/viewportNavigation';

function view() {
  const camera = new PerspectiveCamera(36, 0.5, 0.01, 100);
  const orbit = { target: new Vector3(), minDistance: 0.3, maxDistance: 8 };
  camera.position.set(1, 1, 3);
  camera.lookAt(orbit.target);
  camera.updateMatrixWorld();
  return { camera, orbit };
}
describe('Viewport camera navigation', () => {
  it('keeps horizontal room for the hands when the tablet inspector opens', () => {
    const narrow = touchViewScale(462, 996);
    const taller = touchViewScale(510, 1100);
    expect(462 / 996 / narrow.zoom).toBeCloseTo(0.58);
    expect(510 / 1100 / taller.zoom).toBeCloseTo(0.58);
    expect(narrow.gizmo).toBeLessThan(1.15);
    expect(touchViewScale(772, 424)).toEqual({ zoom: 1, gizmo: 1.15 });
    expect(touchViewScale(404, 694)).toEqual({ zoom: 1, gizmo: 1.15 });
  });
  it('centers a wide selection on portrait displays without changing the orbit angle', () => {
    const { camera, orbit } = view();
    const before = camera.getWorldDirection(new Vector3());
    const points = [new Vector3(-0.4, 1, 0), new Vector3(0.9, 2, 0.1)];
    focusControls(camera, orbit, points);
    camera.lookAt(orbit.target);
    camera.updateMatrixWorld();
    expect(before.distanceTo(camera.getWorldDirection(new Vector3()))).toBeLessThan(1e-8);
    for (const point of points) {
      const p = point.clone().project(camera);
      expect(Math.abs(p.x)).toBeLessThan(1);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
    expect(orbit.target.clone().project(camera).x).toBeCloseTo(0);
  });
  it('can frame a single controller without collapsing the orbit', () => {
    const { camera, orbit } = view();
    focusControls(camera, orbit, [new Vector3(0, 1, 1)]);
    expect(orbit.target).toEqual(new Vector3(0, 1, 1));
    expect(camera.position.distanceTo(orbit.target)).toBeGreaterThan(orbit.minDistance);
  });
  for (const scale of [0.5, 1, 2, 0.01, 10]) {
    it('follows the pinch midpoint, including at zoom limits, scale ' + scale, () => {
      const { camera, orbit } = view();
      const depth = orbit.target.clone().project(camera).z;
      const held = new Vector3(0.4, 0.5, depth).unproject(camera);
      pinchView(camera, orbit, 400, 800, { x: 300, y: 175, dx: 20, dy: -25, scale });
      camera.updateMatrixWorld();
      held.project(camera);
      expect((1 + held.x) * 200).toBeCloseTo(300);
      expect((1 - held.y) * 400).toBeCloseTo(175);
      expect(camera.position.distanceTo(orbit.target)).toBeCloseTo(
        Math.max(0.3, Math.min(8, Math.sqrt(11) * scale)),
      );
    });
  }
});

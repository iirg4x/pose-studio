import { Quaternion, Vector3 } from 'three';
import type { Side } from './physicalModel';
import { gripAxes } from './gripAxes';

// Fit the centerline of a 20 mm lever through the thumb pad and
// curled phalanges of the articulated stock hands. The small oblique
// angle lets the ring and little fingers close around the same rail.
export const leverWrap = [0.845, 0.518, 0.577, 0.639, 0.572] as const;
export const extensionDeg = 15;
export function leverGrip(side: Side) {
  const inside = side === 'r' ? 1 : -1;
  const { grip, q } = gripAxes(side);
  grip.add(new Vector3(0.01043 * inside, -0.00518, 0).applyQuaternion(q));
  q.multiply(
    new Quaternion().setFromUnitVectors(
      new Vector3(0, 0, 1),
      new Vector3(-0.1 * inside, 0.0045, 1).normalize(),
    ),
  );
  return { grip, q };
}

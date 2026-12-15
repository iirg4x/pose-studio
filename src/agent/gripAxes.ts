import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Side } from './physicalModel';

// The handle runs across the curled middle and ring fingers. Manny's
// mirrored hand axes have opposite signs. Build a proper rotation for
// each hand, keeping the local Y up and its long axis along Z.
export function gripAxes(side: Side) {
  const sign = side === 'l' ? 1 : -1;
  const grip = new Vector3(0.075, 0.018, 0.003).multiplyScalar(sign);
  const up = new Vector3(-sign, 0, -0.19 * sign).normalize();
  const forward = new Vector3(0.19 * sign, 0, -sign).normalize();
  const x = up.clone().cross(forward).normalize();
  const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, up, forward));
  return { grip, q, up };
}

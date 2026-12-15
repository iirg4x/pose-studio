import type { V3 } from '../core/model';
import type { LowBox } from './crossing';

/** Coordinates are inertial, in metres. The approach floor continues
 * outside the width and at the ends of this finite flight. */
export interface Staircase {
  prop: 'prop:staircase';
  count: number;
  riseM: number;
  runM: number;
  widthM: number;
  startZ: number;
  landingM: number;
}

export function stairBoxes(stair: Staircase, floorY: number): LowBox[] {
  const { count, riseM, runM, widthM, startZ, landingM } = stair;
  return Array.from({ length: count }, (_, i) => {
    const z = startZ + i * runM;
    return {
      name: 'tread-' + (i + 1),
      min: [-widthM / 2, floorY, z] as V3,
      max: [widthM / 2, floorY + (i + 1) * riseM, z + (i === count - 1 ? landingM : runM)] as V3,
    };
  });
}

export function surfaceAt(treads: LowBox[], floorY: number, x: number, z: number) {
  // At a shared edge the higher (solid) side wins.
  for (let i = treads.length - 1; i >= 0; i--) {
    const { min, max } = treads[i];
    if (x >= min[0] && x <= max[0] && z >= min[2] - 1e-9 && z <= max[2] + 1e-9) return max[1];
  }
  return floorY;
}

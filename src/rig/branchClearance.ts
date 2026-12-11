import { Quaternion, Vector3 } from 'three';
import type { Joint, Vec3, WeightResult } from './types';
import type { TriangleContact } from './triangleContacts';

// When a limb straddles two faces of a solid object, the normals of the
// separate intersections can cancel. Propose one rigid turn for the whole
// mobile branch. The exact mesh query must still accept the result.
export function branchClearance(
  joints: Joint[],
  pins: number[],
  triangles: Uint32Array,
  binding: WeightResult,
  obstacle: Float32Array,
) {
  const low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < obstacle.length; i++) {
    const k = i % 3;
    low[k] = Math.min(low[k], obstacle[i]);
    high[k] = Math.max(high[k], obstacle[i]);
  }
  const children = joints.map(() => 0);
  joints.forEach(({ parent }) => {
    if (parent >= 0) children[parent]++;
  });
  const fixed = new Set(pins);
  const pivots = joints.map(({ parent }, id) => {
    while (parent >= 0 && children[parent] === 1 && !fixed.has(id)) {
      id = parent;
      parent = joints[id].parent;
    }
    return id;
  });
  const { indices, weights } = binding;
  let previous = -1,
    side = 0;
  return function* candidates(pose: Vec3[], world: Float32Array, hits: TriangleContact[]) {
    const vote = new Float64Array(joints.length);
    for (const { external, a } of hits)
      if (external) {
        for (let c = 0; c < 3; c++) {
          const start = 4 * triangles[a * 3 + c];
          for (let k = start; k < start + 4; k++) vote[pivots[indices[k]]] += weights[k];
        }
      }
    const pivot = vote.indexOf(Math.max(...vote));
    if (vote[pivot] === 0) {
      previous = -1;
      return;
    }
    const moving = new Set([pivot]);
    for (const [id, { parent }] of joints.entries()) {
      if (!moving.has(parent)) continue;
      if (fixed.has(id)) return;
      moving.add(id);
    }
    if (moving.size < 2) return;
    const center = new Vector3(...pose[pivot]);
    // Evaluate both exits along each axis. Use only vertices inside the
    // obstacle's footprint on the other two axes to bound the required turn.
    const margins = Array.from({ length: 6 }, () => ({ distance: 0, vertex: -1 }));
    for (let v = 0; v < world.length / 3; v++) {
      let share = 0;
      for (let k = 4 * v; k < 4 * v + 4; k++) if (moving.has(indices[k])) share += weights[k];
      if (share < 0.35) continue;
      for (let axis = 0; axis < 3; axis++) {
        const b = (axis + 1) % 3,
          c = (axis + 2) % 3;
        if (
          world[3 * v + b] < low[b] - 0.01 ||
          world[3 * v + b] > high[b] + 0.01 ||
          world[3 * v + c] < low[c] - 0.01 ||
          world[3 * v + c] > high[c] + 0.01
        )
          continue;
        for (const sign of [-1, 1]) {
          const id = 2 * axis + (sign > 0 ? 1 : 0);
          const d = sign * ((sign > 0 ? high[axis] : low[axis]) - world[3 * v + axis]);
          if (d > margins[id].distance) margins[id] = { distance: d, vertex: v };
        }
      }
    }
    const options = margins
      .flatMap(({ distance, vertex }, id) => {
        if (vertex < 0) return [];
        const normal = new Vector3().setComponent(id >> 1, id & 1 ? 1 : -1);
        const point = new Vector3().fromArray(world, vertex * 3).sub(center);
        const axis = point.clone().cross(normal);
        const reach = axis.length();
        if (reach < 1e-6) return [];
        const angle = Math.atan2(distance + 0.003, reach);
        return [
          {
            id,
            axis: axis.normalize(),
            angle,
            cost: angle * (previous === pivot && side === id ? 0.42 : 1),
          },
        ];
      })
      .filter((o) => o.angle < 1.2)
      .sort((a, b) => a.cost - b.cost);
    for (const option of options.slice(0, 2)) {
      for (const extra of [1.12, 1.55]) {
        const rotation = new Quaternion().setFromAxisAngle(
          option.axis,
          Math.min(option.angle * extra, 1.25),
        );
        const points = pose.map((p, i) =>
          !moving.has(i) || i === pivot
            ? p
            : new Vector3(...p).sub(center).applyQuaternion(rotation).add(center).toArray(),
        );
        yield {
          points,
          accept() {
            previous = pivot;
            side = option.id;
          },
        };
      }
    }
  };
}

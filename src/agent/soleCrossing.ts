import { Vector3, type Matrix4 } from 'three';
import type { LowBox } from './crossing';

// Compare all corners with the static volume. A translated control,
// rotated asset or edited uniform scale can all invalidate the crossing.
export function obstacleAlignment(box: LowBox, world: Matrix4) {
  const lo = new Vector3(...box.min),
    hi = new Vector3(...box.max);
  const center = lo.clone().lerp(hi, 0.5);
  let mismatch = 0;
  for (const x of [lo.x, hi.x])
    for (const y of [lo.y, hi.y])
      for (const z of [lo.z, hi.z]) {
        const point = new Vector3(x, y, z);
        const moved = point.clone().sub(center).applyMatrix4(world);
        mismatch = Math.max(mismatch, point.distanceTo(moved));
      }
  return mismatch;
}

// Lowest point of the convex sole over a rectangle in XZ. At the
// minimum, either a vertex is inside, an edge meets a side, or a face
// meets a box corner. Include each case even for a thin obstacle.
export function lowSole(points: Vector3[], box: LowBox) {
  let low: Vector3 | undefined;
  const {
    min: [x0, , z0],
    max: [x1, , z1],
  } = box;
  let xmin = Infinity,
    xmax = -Infinity,
    zmin = Infinity,
    zmax = -Infinity;
  for (const p of points) {
    xmin = Math.min(xmin, p.x);
    xmax = Math.max(xmax, p.x);
    zmin = Math.min(zmin, p.z);
    zmax = Math.max(zmax, p.z);
  }
  if (zmax < z0 || zmin > z1 || xmax < x0 || xmin > x1) return;
  const accept = (q: Vector3) => {
    if (!low || q.y < low.y) low = q;
  };
  const corners = [
    [x0, z0],
    [x0, z1],
    [x1, z0],
    [x1, z1],
  ].filter(([x, z]) => x >= xmin && x <= xmax && z >= zmin && z <= zmax);
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    if (a.x >= x0 && a.x <= x1 && a.z >= z0 && a.z <= z1) accept(a);
    for (let j = i + 1; j < points.length; j++) {
      const b = points[j];
      const dx = b.x - a.x,
        dz = b.z - a.z;
      if (Math.abs(dx) > 1e-12)
        for (const x of [x0, x1]) {
          const t = (x - a.x) / dx,
            z = a.z + t * dz;
          if (t > 0 && t < 1 && z >= z0 && z <= z1) accept(a.clone().lerp(b, t));
        }
      if (Math.abs(dz) > 1e-12)
        for (const z of [z0, z1]) {
          const t = (z - a.z) / dz,
            x = a.x + t * dx;
          if (t > 0 && t < 1 && x >= x0 && x <= x1) accept(a.clone().lerp(b, t));
        }
      if (!corners.length) continue;
      for (let k = j + 1; k < points.length; k++) {
        const c = points[k];
        const hx = c.x - a.x,
          hz = c.z - a.z;
        const det = dx * hz - dz * hx;
        if (Math.abs(det) < 1e-14) continue;
        for (const [x, z] of corners) {
          const t = ((x - a.x) * hz - (z - a.z) * hx) / det;
          const u = (dx * (z - a.z) - dz * (x - a.x)) / det;
          if (t >= 0 && u >= 0 && t + u <= 1)
            accept(new Vector3(x, a.y + (b.y - a.y) * t + (c.y - a.y) * u, z));
        }
      }
    }
  }
  return low;
}

import { MathUtils, type Vector3 } from 'three';
import { hull, round } from './contactGeometry';
import type { gaitSamples } from './inspectGait';
import type { Side } from './physicalModel';
import { leftOf } from './walkCurve';

/** Signed distance in the floor projection. Positive is the nearest
 * vertex-to-edge distance. For overlap use the smallest separating
 * translation on either set of hull normals. An airborne shoe can
 * overlap a planted one in plan view without touching it in 3D. */
export function soleSeparation(left: Vector3[], right: Vector3[]) {
  const l = hull(left),
    r = hull(right);
  if (l.length < 3 || r.length < 3) return null;
  let gap = -Infinity,
    distanceSq = Infinity;
  function inspect(a: Vector3[], b: Vector3[]) {
    for (let i = 0; i < a.length; i++) {
      const p = a[i],
        q = a[(i + 1) % a.length],
        dx = q.x - p.x,
        dz = q.z - p.z;
      const lengthSq = dx * dx + dz * dz;
      let outside = Infinity;
      for (const v of b) {
        const x = v.x - p.x,
          z = v.z - p.z;
        outside = Math.min(outside, x * dz - z * dx);
        const t = MathUtils.clamp((x * dx + z * dz) / lengthSq, 0, 1);
        distanceSq = Math.min(distanceSq, (x - t * dx) ** 2 + (z - t * dz) ** 2);
      }
      gap = Math.max(gap, outside / Math.sqrt(lengthSq));
    }
  }
  inspect(l, r);
  inspect(r, l);
  return gap > 0 ? Math.sqrt(distanceSq) : gap;
}

type Rows = ReturnType<ReturnType<typeof gaitSamples>['read']>;

/** Ground-relative metrics from the final articulated shoes. Track the
 * first and last overlap samples so a reviewer can inspect each pass. */
export function footPlacement(rows: Rows, steps: { side: Side; land: number }[], sub: number) {
  type Gap = { frame: number; mm: number; leftClearanceMm: number; rightClearanceMm: number };
  let closest: Gap | undefined;
  const overlaps: { from: number; to: number; closest: Gap }[] = [];
  let active: (typeof overlaps)[number] | undefined;
  let measured = 0;
  for (const row of rows) {
    if (row.separation === null) {
      active = undefined;
      continue;
    }
    measured++;
    const value: Gap = {
      frame: round(row.frame),
      mm: round(1000 * row.separation),
      leftClearanceMm: round(1000 * row.l.clearance),
      rightClearanceMm: round(1000 * row.r.clearance),
    };
    if (!closest || value.mm < closest.mm) closest = value;
    if (value.mm >= 0) active = undefined;
    else if (!active) {
      active = { from: value.frame, to: value.frame, closest: value };
      overlaps.push(active);
    } else {
      active.to = value.frame;
      if (value.mm < active.closest.mm) active.closest = value;
    }
  }
  const landings = steps.map(({ land, side }) => {
    const row = rows[land * sub];
    const left = leftOf(row.rootYaw);
    const heelWidthMm = 1000 * row.l.heel.clone().sub(row.r.heel).dot(left);
    const { hip, kneePoint: knee, anklePoint: ankle, heading } = row[side];
    // Compare the knee to the hip-ankle line at its own height. Avoid
    // reporting a horizontal estimate when the leg is nearly level.
    const fraction = (hip.y - knee.y) / (hip.y - ankle.y);
    const offset =
      Math.abs(hip.y - ankle.y) > 0.1
        ? (side === 'l' ? 1 : -1) *
          1000 *
          knee.clone().sub(hip.clone().lerp(ankle, fraction)).dot(left)
        : null;
    const yaw = MathUtils.euclideanModulo(heading - row.rootYaw + 180, 360) - 180;
    return {
      side,
      frame: land,
      heelWidthMm: round(heelWidthMm),
      kneeOutMm: offset === null ? null : round(offset),
      toeOutDeg: round(side === 'l' ? yaw : -yaw),
    };
  });
  return { projected: true, measured, closest: closest ?? null, overlaps, landings };
}

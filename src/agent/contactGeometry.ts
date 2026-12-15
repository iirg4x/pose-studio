import { Matrix4, Quaternion, Vector3 } from 'three';
import type { V3 } from '../core/model';
import type { MannyRig } from '../scene/rig';
import type { Obstacle, Settings, Side } from './physicalModel';

export const position = (m: Matrix4) => new Vector3().setFromMatrixPosition(m);
export const orientation = (m: Matrix4) =>
  new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(m)).normalize();
export const round = (x: number) => +x.toFixed(6);
export const xyz = (v: Vector3) => v.toArray().map(round) as V3;
export const horizontal = (v: Vector3) => v.clone().setY(0);

/** Monotone chain in the ground XZ plane. Degenerate point and line contacts are legal. */
export function hull(points: Vector3[]) {
  const sorted = points
    .slice()
    .sort((a, b) => a.x - b.x || a.z - b.z)
    .filter((p, i, arr) => !i || p.x !== arr[i - 1].x || p.z !== arr[i - 1].z);
  if (sorted.length < 3) return sorted;
  function chain(values: Vector3[]) {
    const result: Vector3[] = [];
    for (const p of values) {
      while (result.length > 1) {
        const a = result.at(-2)!,
          b = result.at(-1)!;
        if ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x) > 1e-12) break;
        result.pop();
      }
      result.push(p);
    }
    return result.slice(0, -1);
  }
  return [...chain(sorted), ...chain(sorted.slice().reverse())];
}

export function closestOnSegment(p: Vector3, a: Vector3, b: Vector3) {
  const ab = b.clone().sub(a);
  const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / (ab.lengthSq() || 1)));
  return a.clone().addScaledVector(ab, t);
}

/** Positive margin means inside. Also return the nearest feasible point for repair. */
export function pressureMargin(p: Vector3, polygon: Vector3[]) {
  if (!polygon.length) return null;
  let inside = polygon.length >= 3,
    nearest = polygon[0],
    d = Infinity;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    if ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x) < -1e-10) inside = false;
    // Pressure margin is measured horizontally even when contacts sit
    // on separate surfaces. Their true heights enter the wrench solve.
    const q = closestOnSegment(
      p,
      a.y === p.y ? a : a.clone().setY(p.y),
      b.y === p.y ? b : b.clone().setY(p.y),
    );
    const dist = p.distanceTo(q);
    if (dist < d) {
      d = dist;
      nearest = q;
    }
  });
  return { margin: inside ? d : -d, projected: inside ? p.clone() : nearest };
}

/** Squared-distance minimizer for two finite capsules' axes. */
export function segmentDistance(a: Vector3, b: Vector3, c: Vector3, d: Vector3) {
  const u = b.clone().sub(a),
    v = d.clone().sub(c),
    w = a.clone().sub(c);
  const uu = u.dot(u),
    vv = v.dot(v),
    uv = u.dot(v),
    uw = u.dot(w),
    vw = v.dot(w);
  const det = uu * vv - uv * uv;
  if (det > 1e-18) {
    const s = (uv * vw - vv * uw) / det,
      t = (uu * vw - uv * uw) / det;
    if (s >= 0 && s <= 1 && t >= 0 && t <= 1)
      return w.addScaledVector(u, s).addScaledVector(v, -t).length();
  }
  return Math.min(
    a.distanceTo(closestOnSegment(a, c, d)),
    b.distanceTo(closestOnSegment(b, c, d)),
    c.distanceTo(closestOnSegment(c, a, b)),
    d.distanceTo(closestOnSegment(d, a, b)),
  );
}

/** Between each pair of box-face crossings, squared distance to the AABB is quadratic. */
export function obstacleDistance(a: Vector3, b: Vector3, o: Obstacle) {
  if ('radius' in o) {
    const center = new Vector3(...o.center);
    return center.distanceTo(closestOnSegment(center, a, b)) - o.radius;
  }
  const p = a.toArray(),
    u = b.clone().sub(a).toArray(),
    cuts = [0, 1];
  for (let i = 0; i < 3; i++)
    if (Math.abs(u[i]) > 1e-12)
      for (const bound of [o.min[i], o.max[i]]) {
        const t = (bound - p[i]) / u[i];
        if (t > 0 && t < 1) cuts.push(t);
      }
  cuts.sort((x, y) => x - y);
  let best = Infinity;
  for (let k = 1; k < cuts.length; k++) {
    const lo = cuts[k - 1],
      hi = cuts[k],
      mid = (lo + hi) / 2;
    let num = 0,
      den = 0;
    for (let i = 0; i < 3; i++) {
      const value = p[i] + u[i] * mid;
      if (value >= o.min[i] && value <= o.max[i]) continue;
      const boundary = value < o.min[i] ? o.min[i] : o.max[i];
      num += (boundary - p[i]) * u[i];
      den += u[i] * u[i];
    }
    const t = den ? Math.max(lo, Math.min(hi, num / den)) : mid;
    let sum = 0;
    for (let i = 0; i < 3; i++) {
      const v = p[i] + u[i] * t;
      sum += Math.max(o.min[i] - v, 0, v - o.max[i]) ** 2;
    }
    best = Math.min(best, sum);
  }
  return Math.sqrt(best);
}

// Longitudinal station, inside and outside offsets, height above the
// sole (mm) and material anchor. The turned-up rim clears the ground
// when level, but it can be the low point during the airborne swing.
// Measurements from the rest mesh in the shoe's own coordinate system.
const outsole = [
  [-47, -13, 14, 4.8, 'sole'],
  [-37.5, -22, 26, 0, 'heel'],
  [-12, -27, 29, 0, 'sole'],
  [20, -17, 33, 0, 'sole'],
  [60, -6, 38, 0, 'sole'],
  [103, -17, 46, 0, 'sole'],
  [132, -31, 51, 0, 'sole'],
  [149, -34, 50, 0, 'sole'],
  [153, -36, 48, 0, 'sole'],
  [174, -36, 44, 0, 'sole'],
  [194, -29, 33, 0, 'toe'],
  [208, -24, 26, 4.3, 'sole'],
  [221, -13, 12, 9.8, 'sole'],
] as const;

/** Default footprint from Manny's skinned rest shoe. Keep the same calibration on
 * the mesh-free live solver. Adapt to motion proportions, or accept measured soles. */
export function shoeGeometry(rig: MannyRig, side: Side, settings: Settings) {
  const foot = rig.rest.get('foot_' + side)!.world,
    ball = rig.rest.get('ball_' + side)!.world;
  const ankle = position(foot),
    toeJoint = position(ball);
  const forward = horizontal(toeJoint.clone().sub(ankle));
  const scale = forward.length() / 0.1502;
  if (scale < 1e-4) throw Error('Cannot measure foot heading for ' + side);
  forward.normalize();
  const right = new Vector3().crossVectors(new Vector3(0, 1, 0), forward);
  const sign = side === 'l' ? 1 : -1;
  const contour = settings.soleProfile === 'contour';
  const samples = contour
    ? outsole.flatMap(([z, inside, outside, rise]) =>
        [inside, outside].map((x) =>
          forward
            .clone()
            .multiplyScalar(0.001 * z * scale)
            .addScaledVector(right, 0.001 * sign * x * scale)
            .setY((-0.08258 + rise * 0.001) * scale),
        ),
      )
    : (settings.soles?.[side].map((p) => new Vector3(...p)) ??
      [
        [-0.053, 0.036],
        [-0.012, 0.044],
        [0.11, 0.053],
        [0.174, 0.051],
        [0.224, 0.034],
      ].flatMap(([z, w]) =>
        [-1, 1].map((k) =>
          forward
            .clone()
            .multiplyScalar(z * scale)
            .addScaledVector(right, (k * w + sign * 0.0072) * scale)
            .setY(-0.08258 * scale),
        ),
      ));
  const extent = samples.map((p) => p.dot(forward)),
    back = Math.min(...extent),
    front = Math.max(...extent);
  const low = Math.min(...samples.map((p) => p.y));
  const band = (z: number) =>
    Math.abs(z - back) < (front - back) * 0.035
      ? 'heel'
      : Math.abs(z - front) < (front - back) * 0.035
        ? 'toe'
        : 'sole';
  const patches = contour ? samples.map((_, i) => outsole[Math.floor(i / 2)][4]) : extent.map(band);
  const lowest = samples.map((p, i) => (p.y <= low + 0.005 ? i : -1)).filter((i) => i >= 0);
  if (hull(samples).length < 3) throw Error('A shoe hull must enclose a nonzero ground area.');
  const anchor = (kind: 'heel' | 'toe' | 'sole') => {
    // Keep nominal sole marks identical as the sampling density changes.
    if (contour && kind === 'sole')
      return forward
        .clone()
        .multiplyScalar(0.0886 * scale)
        .addScaledVector(right, sign * 0.0072 * scale)
        .setY(low);
    const candidates = samples.filter((_, i) =>
      kind === 'sole' ? lowest.includes(i) : patches[i] === kind,
    );
    return candidates
      .reduce((v, p) => v.add(p), new Vector3())
      .divideScalar(candidates.length)
      .setY(low);
  };
  const inverse = orientation(foot).invert();
  const pivot = (key: 'heel' | 'toe' | 'sole') => anchor(key).applyQuaternion(inverse);
  type SolePoint = {
    toe: boolean;
    offset: Vector3;
    patch: (typeof patches)[number];
    blend?: { foot: Vector3; footWeight: number };
  };
  const points: SolePoint[] = samples.map((v, i) => {
    const toe = !settings.soles && extent[i] > forward.dot(toeJoint.clone().sub(ankle)) + 0.001;
    const offset = toe
      ? v.clone().add(ankle).sub(toeJoint).applyQuaternion(orientation(ball).invert())
      : v.clone().applyQuaternion(inverse);
    return { toe, offset, patch: patches[i] };
  });
  // During a stair push-off the sole bends across the ball joint.
  // Three measured patches reach the lowest point in succession as
  // the heel peels. Use their actual blend weights in both planning
  // and posed contact tests, including on a mesh-free live rig.
  if (contour && settings.staircase) {
    const samples =
      side === 'l'
        ? [
            [161.493, 27.205, -82.512, 0.32462],
            [163.884, 36.022, -82.173, 0.33002],
            [171.86, 32.458, -81.917, 0.21305],
          ]
        : [
            [161.399, -27.217, -82.518, 0.32462],
            [163.79, -36.035, -82.179, 0.33002],
            [171.767, -32.471, -81.923, 0.21305],
          ];
    for (const [z, x, y, footWeight] of samples) {
      const v = forward
        .clone()
        .multiplyScalar(z)
        .addScaledVector(right, x)
        .setY(y)
        .multiplyScalar(0.001 * scale);
      points.push({
        toe: true,
        patch: 'sole',
        offset: v.clone().add(ankle).sub(toeJoint).applyQuaternion(orientation(ball).invert()),
        blend: { foot: v.applyQuaternion(inverse), footWeight },
      });
    }
  }
  return {
    points,
    contour,
    sole: pivot('sole'),
    heel: pivot('heel'),
    toe: pivot('toe'),
    rest: orientation(foot),
    ankle,
    right,
  };
}

export type Shoe = ReturnType<typeof shoeGeometry>;
export type Shoes = Record<Side, Shoe>;

export function measureShoe(rig: MannyRig, side: Side, shoe: Shoe, floor: number) {
  const foot = rig.bones.get('foot_' + side)!.matrixWorld,
    ball = rig.bones.get('ball_' + side)!.matrixWorld;
  const points = shoe.points.map((p) => {
    const q = p.offset.clone().applyMatrix4(p.toe ? ball : foot);
    if (p.blend) q.lerp(p.blend.foot.clone().applyMatrix4(foot), p.blend.footWeight);
    return q;
  });
  const min = Math.min(...points.map((p) => p.y));
  const bottom = points.filter((p) => p.y - min < 0.004);
  const indices = points.flatMap((p, i) => (p.y - min < 0.004 ? [i] : []));
  const patch = indices.every((i) => shoe.points[i].patch === 'heel')
    ? 'heel'
    : indices.every((i) => shoe.points[i].patch === 'toe')
      ? 'toe'
      : 'sole';
  const polygon = hull(bottom.map((p) => p.clone().setY(floor)));
  const anchor = (name: 'heel' | 'toe' | 'sole') => {
    if (name === 'sole') return shoe.sole.clone().applyMatrix4(foot);
    const chosen = points.filter((_, i) => shoe.points[i].patch === name);
    return chosen.reduce((a, b) => a.add(b), new Vector3()).divideScalar(chosen.length);
  };
  return {
    min,
    polygon,
    points,
    patch,
    sole: anchor('sole'),
    heel: anchor('heel'),
    toe: anchor('toe'),
  } as const;
}

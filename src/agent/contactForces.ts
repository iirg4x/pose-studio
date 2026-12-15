import { MathUtils, Matrix3, Vector3 } from 'three';
import { round, xyz } from './contactGeometry';
import { sides, type Side } from './physicalModel';

export type ContactPoints = Record<Side, Vector3[]>;
type Wrench = { force: Vector3; cop: Vector3; yaw: number };

interface Vertex {
  side: Side;
  point: Vector3;
  x: number;
  y: number;
  z: number;
  n: number;
  u: number;
  v: number;
  prevN: number;
  prevU: number;
  prevV: number;
}

/** The net wrench does not say which foot brakes. Start from a
 * feasible solution. At double support prefer compressive lines of
 * action towards a common height, retaining all vertical pressures.
 * Constant translation and rotation on the centred, RMS-normalized
 * contact patch are orthogonal with the normal loads as weights.
 * Recover their three target moments after each friction projection.
 * Commit only on convergence, otherwise keep the original forces. */
function compressiveShear(
  nodes: Vertex[],
  radius: number,
  mu: number,
  height: number,
  blend: number,
) {
  if (!(height > 0) || !Number.isFinite(height) || !mu || !(blend > 0)) return false;
  let total = 0,
    x = 0,
    z = 0,
    u = 0,
    v = 0;
  for (const q of nodes) {
    total += q.n;
    x += q.n * q.x;
    z += q.n * q.z;
    u += q.u;
    v += q.v;
  }
  if (total < 1e-8) return false;
  x /= total;
  z /= total;
  let variance = 0,
    turn = 0;
  for (const q of nodes) {
    const dx = q.x - x,
      dz = q.z - z;
    variance += q.n * (dx * dx + dz * dz);
    turn += dz * q.u - dx * q.v;
  }
  const spread = Math.sqrt(variance / total);
  if (spread * radius < 0.005) return false;
  turn /= spread;
  const compression = (radius * spread) / (mu * height);
  let tx = u / total,
    tz = v / total,
    yaw = turn / total;
  for (let i = 0; i < 48; i++) {
    let du = u,
      dv = v,
      dw = turn;
    for (const q of nodes) {
      const dx = (q.x - x) / spread,
        dz = (q.z - z) / spread;
      const a = tx - compression * dx + yaw * dz,
        b = tz - compression * dz - yaw * dx;
      const scale = q.n / Math.max(1, Math.hypot(a, b));
      q.prevU = a * scale;
      q.prevV = b * scale;
      du -= q.prevU;
      dv -= q.prevV;
      dw -= dz * q.prevU - dx * q.prevV;
    }
    if (Math.hypot(du, dv, dw) < 1e-10) {
      // Both solutions produce the same wrench in the same convex
      // friction cones. Ease between them as walking speed builds.
      for (const q of nodes) {
        q.u = MathUtils.lerp(q.u, q.prevU, blend);
        q.v = MathUtils.lerp(q.v, q.prevV, blend);
      }
      return true;
    }
    tx += du / total;
    tz += dv / total;
    yaw += dw / total;
  }
  return false;
}

/** Find a feasible set of unilateral Coulomb forces at the measured shoe vertices.
 * In normalized units every vertex has (n,u,v) in the unit second-order cone.
 * Six rows encode vertical load, two pressure moments, shear and axial moment.
 * Scaling positions by their RMS radius and removing their mean bounds the squared
 * operator norm by the vertex count. This gives a fixed projected gradient step.
 * The distribution is generally non-unique. Never infer individual muscle forces. */
export function distribute(
  points: ContactPoints,
  required: Wrench,
  mu: number,
  pressureSlackM = 0,
  compressionHeightM?: number,
  compressionBlend = 1,
) {
  const nodes: Vertex[] = [];
  const origin = new Vector3();
  for (const side of sides)
    for (const point of points[side]) {
      nodes.push({ side, point, x: 0, y: 0, z: 0, n: 0, u: 0, v: 0, prevN: 0, prevU: 0, prevV: 0 });
      origin.add(point);
    }
  const count = nodes.length,
    { force, cop, yaw } = required;
  if (!count || !(force.y > 0) || !Number.isFinite(mu) || mu < 0)
    throw Error('Expected loaded contact points and nonnegative friction.');
  origin.divideScalar(count);
  const radius = Math.max(
    0.01,
    Math.sqrt(nodes.reduce((sum, q) => sum + q.point.distanceToSquared(origin), 0) / count),
  );
  const raised = nodes.some((q) => Math.abs(q.point.y - origin.y) > 1e-9);
  for (const q of nodes) {
    q.y = raised ? (mu * (q.point.y - origin.y)) / radius : 0;
    q.x = (q.point.x - origin.x) / radius;
    q.z = (q.point.z - origin.z) / radius;
  }
  const arm = cop.clone().sub(origin);
  // A pair of toe edges is far wider than it is deep. Whiten only the
  // pressure rows of this least-squares problem, retaining the original
  // Cartesian residuals for the convergence and separation certificates.
  const xx = nodes.reduce((s, q) => s + q.x * q.x, 0) / count;
  const zz = nodes.reduce((s, q) => s + q.z * q.z, 0) / count;
  const xz = nodes.reduce((s, q) => s + q.x * q.z, 0) / count;
  const det = xx * zz - xz * xz;
  // On separate treads a horizontal reaction also contributes a
  // pitch/roll moment. The three rows now couple. Centre each coordinate
  // first so translations still decouple, then whiten this 3x3 Gram block.
  let inverse: Matrix3 | undefined;
  if (raised) {
    const yy = nodes.reduce((s, q) => s + q.y * q.y, 0) / count;
    const xy = nodes.reduce((s, q) => s + q.x * q.y, 0) / count;
    const yz = nodes.reduce((s, q) => s + q.y * q.z, 0) / count;
    const gram = new Matrix3().set(xx + yy, xz, -yz, xz, zz + yy, xy, -yz, xy, xx + zz);
    // In a degenerate patch its trace still bounds the spectral radius.
    inverse =
      gram.determinant() > 1e-10
        ? gram.invert()
        : new Matrix3().multiplyScalar(1 / Math.max(1, 2 * (xx + yy + zz)));
  }
  const moment = arm.clone().cross(force);
  moment.y += yaw;
  const shear = (mu || 1) * force.y;
  const tx = (arm.x - (arm.y * force.x) / force.y) / radius,
    tz = (arm.z - (arm.y * force.z) / force.y) / radius,
    tu = force.x / shear,
    tv = force.z / shear,
    ty = moment.y / (radius * shear);
  let t = 1,
    gap = 0,
    solved = false;
  for (let k = 0; k < 1024; k++) {
    const next = 0.5 * (1 + Math.sqrt(1 + 4 * t * t)),
      beta = (t - 1) / next;
    t = next;
    let dn = 1,
      dx = tx,
      dz = tz,
      du = tu,
      dv = tv,
      dy = ty;
    for (const q of nodes) {
      const n = q.n + beta * (q.n - q.prevN),
        u = q.u + beta * (q.u - q.prevU),
        v = q.v + beta * (q.v - q.prevV);
      dn -= n;
      dx -= q.x * n - q.y * u;
      dz -= q.z * n - q.y * v;
      du -= u;
      dv -= v;
      dy -= q.z * u - q.x * v;
      q.prevN = q.n;
      q.prevU = q.u;
      q.prevV = q.v;
      q.n = n;
      q.u = u;
      q.v = v;
    }
    const step = inverse ? new Vector3(dx, dz, dy).applyMatrix3(inverse) : undefined;
    const px = step?.x ?? (det > 1e-7 ? (zz * dx - xz * dz) / det : dx);
    const pz = step?.y ?? (det > 1e-7 ? (xx * dz - xz * dx) / det : dz);
    const py = step?.z ?? dy;
    for (const q of nodes) {
      let n = q.n + (dn + q.x * px + q.z * pz) / count;
      let u = mu === 0 ? 0 : q.u + (du + q.z * py - q.y * px) / count;
      let v = mu === 0 ? 0 : q.v + (dv - q.x * py - q.y * pz) / count;
      const r = Math.hypot(u, v);
      if (r <= -n) n = u = v = 0;
      else if (r > n) {
        n = 0.5 * (r + n);
        u *= n / r;
        v *= n / r;
      }
      q.n = n;
      q.u = u;
      q.v = v;
    }
    if (k % 4 !== 3) continue;
    dn = 1;
    dx = tx;
    dz = tz;
    du = tu;
    dv = tv;
    dy = ty;
    for (const q of nodes) {
      dn -= q.n;
      dx -= q.x * q.n - q.y * q.u;
      dz -= q.z * q.n - q.y * q.v;
      du -= q.u;
      dv -= q.v;
      dy -= q.z * q.u - q.x * q.v;
    }
    const len = Math.hypot(dx, dz, du, dv, dy);
    if (Math.hypot(dn, len) < 1e-7) {
      solved = true;
      break;
    }
    if (len < 1e-12) continue;
    // Any feasible normalized load is a convex combination of vertex disks.
    // A separating direction proves impossibility, even after allowing the
    // configured pressure uncertainty. Iteration exhaustion alone proves nothing.
    let support = -Infinity;
    for (const q of nodes) {
      const shearSupport =
        mu === 0 ? 0 : Math.hypot(du + dy * q.z - dx * q.y, dv - dy * q.x - dz * q.y);
      support = Math.max(support, dx * q.x + dz * q.z + shearSupport);
    }
    const bound =
      (tx * dx +
        tz * dz +
        tu * du +
        tv * dv +
        ty * dy -
        support -
        (Math.hypot(dx, dz) * pressureSlackM) / radius) /
      len;
    gap = Math.max(gap, bound);
    if (gap > 1e-5) break;
  }
  const shaped =
    solved &&
    !raised &&
    compressionHeightM !== undefined &&
    points.l.length > 0 &&
    points.r.length > 0 &&
    compressiveShear(
      nodes,
      radius,
      mu,
      compressionHeightM,
      MathUtils.clamp(compressionBlend, 0, 1),
    );
  const residual = force.clone(),
    misfit = moment.clone();
  const feet = sides.flatMap((side) => {
    const f = new Vector3(),
      m = new Vector3(),
      p = new Vector3();
    for (const q of nodes)
      if (q.side === side) {
        const load = new Vector3(q.u * shear, q.n * force.y, q.v * shear);
        f.add(load);
        p.addScaledVector(q.point, load.y);
        m.add(q.point.clone().sub(origin).cross(load));
      }
    residual.sub(f);
    misfit.sub(m);
    if (f.y < 1e-7) return [];
    p.divideScalar(f.y);
    const free = m.sub(p.clone().sub(origin).cross(f)).y;
    return [
      {
        side,
        forceN: xyz(f),
        cop: xyz(p),
        freeMomentNm: round(free),
        fraction: round(f.y / force.y),
      },
    ];
  });
  const status: 'solved' | 'infeasible' | 'unresolved' = solved
    ? 'solved'
    : gap > 1e-5
      ? 'infeasible'
      : 'unresolved';
  return {
    status,
    feet: solved ? feet : [],
    ...(compressionHeightM === undefined
      ? {}
      : { shearModel: !solved ? null : shaped ? 'compressive' : 'feasible' }),
    origin: xyz(origin),
    forceErrorN: round(residual.length()),
    momentErrorNm: round(misfit.length()),
    separation: round(gap),
  };
}

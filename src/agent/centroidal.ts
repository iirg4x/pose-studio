import { Vector3, type Quaternion } from 'three';
import { envelope, type Settings } from './physicalModel';

export interface Segment {
  id: string;
  origin?: Vector3;
  body?: string;
  kg: number;
  center: Vector3;
  /** Transverse radius of gyration vector along the link, in metres. */
  radius: Vector3;
  /** Principal offsets spanning a torso section or a payload. */
  section?: [Vector3, Vector3];
}
export interface Applied {
  body?: string;
  point: Vector3;
  force: Vector3;
  torque: Vector3;
}
export interface BodyState {
  frame?: number;
  /** Reference plane for reducing a 3D wrench. Actual loads act on the individual treads. */
  supportY?: number;
  segments: Segment[];
  com: Vector3;
  loads: Applied[];
}

// Winter, Biomechanics and Motor Control of Human Movement, table 4.1.
// Mass fraction, COM fraction from the proximal end, transverse gyration fraction.
const links = [
  ['thigh', 'calf', 0.1, 0.433, 0.323],
  ['calf', 'foot', 0.0465, 0.433, 0.302],
  ['foot', 'ball', 0.0145, 0.5, 0.475],
  ['upperarm', 'lowerarm', 0.028, 0.436, 0.322],
  ['lowerarm', 'hand', 0.016, 0.43, 0.303],
  ['hand', 'middle_01', 0.006, 0.506, 0.297],
] as const;

export function bodyState(
  settings: Settings,
  at: (id: string) => Vector3,
  payloads: { center: Vector3; axes?: [Vector3, Vector3, Vector3] }[],
  loads: Applied[],
  rotation: (name: string) => Quaternion,
): BodyState {
  const segments: Segment[] = [];
  const add = (
    id: string,
    kg: number,
    center: Vector3,
    radius = new Vector3(),
    origin?: Vector3,
    body = id,
  ) => segments.push({ id, kg, center, radius, origin, body });
  for (const s of ['_l', '_r'])
    for (const [a, b, m, t, k] of links) {
      const start = at(a + s),
        end = at(b + s);
      add(
        a + s,
        settings.massKg * m,
        start.clone().lerp(end, t),
        end.clone().sub(start).multiplyScalar(k),
        start,
      );
    }
  const hip = at('thigh_l').clone().lerp(at('thigh_r'), 0.5);
  const shoulder = at('upperarm_l').clone().lerp(at('upperarm_r'), 0.5);
  if (settings.trunk === 'regional') {
    // Approximate each region as a filled elliptical section along the
    // landmark chord. For a uniform ellipse E[x²]=width²/16. The diameters
    // are measured on the bundled Manny mesh near each region centre.
    const size = at('thigh_l').distanceTo(at('calf_l')) / 0.4334;
    function band(
      id: string,
      base: string,
      frame: string,
      fraction: number,
      lo: Vector3,
      hi: Vector3,
      t: number,
      width: number,
      depth: number,
    ) {
      const q = rotation(frame);
      segments.push({
        id,
        body: base,
        kg: settings.massKg * fraction,
        center: lo.clone().lerp(hi, t),
        radius: hi
          .clone()
          .sub(lo)
          .multiplyScalar(1 / Math.sqrt(12)),
        origin: id === 'pelvis' ? undefined : lo,
        section: [
          new Vector3((size * width) / 4, 0, 0).applyQuaternion(q),
          new Vector3(0, 0, (size * depth) / 4).applyQuaternion(q),
        ],
      });
    }
    band('pelvis', 'pelvis', 'pelvis', 0.142, hip, at('spine_01'), 0.895, 0.329, 0.244);
    band(
      'abdomen',
      'spine_01',
      'spine_02',
      0.139,
      at('spine_01'),
      at('spine_03'),
      0.56,
      0.294,
      0.22,
    );
    band('thorax', 'spine_03', 'spine_04', 0.216, at('spine_03'), shoulder, 0.18, 0.296, 0.229);
  } else add('trunk', settings.massKg * 0.497, hip.lerp(shoulder, 0.5));
  add('head', settings.massKg * 0.081, at('head').clone());
  payloads.forEach(({ center, axes }, i) => {
    const load = settings.payloads[i];
    // A uniform box has E[x²]=width²/12 along each principal axis.
    // Its three rotating offsets carry both spin and rotational energy.
    const radii = axes?.map((v) => v.clone().multiplyScalar(1 / Math.sqrt(3)));
    segments.push({
      id: 'payload_' + i,
      kg: load.massKg,
      body: load.body,
      center,
      radius: radii?.[0] ?? new Vector3(),
      ...(radii ? { section: [radii[1], radii[2]] as [Vector3, Vector3] } : {}),
    });
  });
  const com = segments
    .reduce((v, s) => v.addScaledVector(s.center, s.kg), new Vector3())
    .divideScalar(settings.totalKg);
  return { segments, com, loads };
}

export function acceleration(a: Vector3, b: Vector3, c: Vector3, hz: number) {
  return a
    .clone()
    .sub(b)
    .add(c)
    .sub(b)
    .multiplyScalar(hz * hz);
}

export function windAt(air: Settings['air'], frame: number) {
  const wind = new Vector3(...air.windMps);
  let previous = 0;
  for (const key of air.windKeys ?? []) {
    if (frame < key.frame) {
      const t = Math.max(0, (frame - previous) / (key.frame - previous));
      return wind.lerp(new Vector3(...key.windMps), t * t * (3 - 2 * t));
    }
    wind.fromArray(key.windMps);
    previous = key.frame;
  }
  return wind;
}

/** Quadratic relative-wind drag applied at the whole-body centre of mass. */
export function airForce(velocity: Vector3, air: Settings['air'], frame = 0) {
  const relative = windAt(air, frame).sub(velocity);
  return relative.multiplyScalar(0.5 * air.densityKgM3 * air.dragAreaM2 * relative.length());
}

/** Inverse dynamics about a fixed point on the floor. A moving limb contributes both
 * the moment of its COM force and d/dt(m r x r') = m r x r''. A point mass has r=0. */
export function reaction(
  a: BodyState,
  b: BodyState,
  c: BodyState,
  hz: number,
  settings: Pick<Settings, 'floorY' | 'totalKg' | 'gravityMps2'> & Partial<Pick<Settings, 'air'>>,
  travelA = new Vector3(),
  travelC = new Vector3(),
) {
  const origin = new Vector3(b.com.x, b.supportY ?? settings.floorY, b.com.z);
  const force = new Vector3(),
    moment = new Vector3(),
    gravity = new Vector3(0, settings.gravityMps2, 0);
  const netAcceleration = new Vector3();
  const parts: Applied[] = [];
  const velocity = c.com
    .clone()
    .add(travelC)
    .sub(a.com)
    .sub(travelA)
    .multiplyScalar(hz / 2);
  const wind = settings.air ? windAt(settings.air, b.frame ?? 0) : new Vector3();
  const drag = settings.air ? airForce(velocity, settings.air, b.frame ?? 0) : new Vector3();
  const angularMomentum = new Vector3();
  let kineticJ = 0;
  for (let j = 0; j < b.segments.length; j++) {
    const x = a.segments[j],
      y = b.segments[j],
      z = c.segments[j];
    const acc = acceleration(
      x.center.clone().add(travelA),
      y.center,
      z.center.clone().add(travelC),
      hz,
    );
    netAcceleration.addScaledVector(acc, y.kg / settings.totalKg);
    const f = acc.add(gravity).multiplyScalar(y.kg);
    const speed = z.center
      .clone()
      .add(travelC)
      .sub(x.center)
      .sub(travelA)
      .multiplyScalar(hz / 2);
    angularMomentum.addScaledVector(y.center.clone().sub(b.com).cross(speed), y.kg);
    kineticJ += 0.5 * y.kg * speed.lengthSq();
    force.add(f);
    moment.add(y.center.clone().sub(origin).cross(f));
    const spin = new Vector3();
    function axis(before: Vector3, r: Vector3, after: Vector3) {
      const motion = after
        .clone()
        .sub(before)
        .multiplyScalar(hz / 2);
      angularMomentum.addScaledVector(r.clone().cross(motion), y.kg);
      kineticJ += 0.5 * y.kg * motion.lengthSq();
      spin.addScaledVector(r.clone().cross(acceleration(before, r, after, hz)), y.kg);
    }
    axis(x.radius, y.radius, z.radius);
    if (x.section && y.section && z.section) {
      for (let i = 0; i < 2; i++) axis(x.section[i], y.section[i], z.section[i]);
    }
    moment.add(spin);
    parts.push({ body: y.body ?? y.id, point: y.center, force: f, torque: spin });
  }
  for (const load of b.loads) {
    force.sub(load.force);
    moment.sub(load.point.clone().sub(origin).cross(load.force)).sub(load.torque);
  }
  force.sub(drag);
  moment.sub(b.com.clone().sub(origin).cross(drag));
  const bodyWeight = settings.totalKg * settings.gravityMps2;
  const normal = force.y / bodyWeight;
  // With Y up, (x,0,z) x F = (-z Fy, z Fx - x Fz, x Fy).
  const cop =
    normal > 0.02
      ? origin.clone().add(new Vector3(moment.z / force.y, 0, -moment.x / force.y))
      : null;
  const friction = cop ? Math.hypot(force.x, force.z) / force.y : null;
  const yaw = cop ? moment.y - cop.clone().sub(origin).cross(force).y : null;
  const flightResidual = force.length() / settings.totalKg;
  const angularResidual = moment.clone().sub(b.com.clone().sub(origin).cross(force));
  return {
    force,
    moment,
    cop,
    normal,
    friction,
    yaw,
    flightResidual,
    angularResidual,
    velocity,
    drag,
    wind,
    angularMomentum,
    kineticJ,
    potentialJ: bodyWeight * (b.com.y - settings.floorY),
    dragPowerW: drag.dot(velocity),
    acceleration: netAcceleration,
    parts,
  };
}

/** Solve x - h/(g + ay) * x'' = desired pressure X (or Z) on a finite take.
 * Zero speed at the outer boundaries. The tridiagonal solve also works with
 * a varying positive support force and does not integrate unstable LIPM error. */
export function pressurePath(
  targets: number[],
  heights: number[],
  vertical: number[],
  fps: number,
) {
  const n = targets.length,
    solution = targets.slice(),
    upper = new Array<number>(n);
  if (!n || n !== heights.length || n !== vertical.length || !Number.isFinite(fps) || fps <= 0)
    throw Error('Invalid pressure path.');
  for (let i = 0; i < n; i++) {
    if (
      !(heights[i] > 0 && vertical[i] > 0 && Number.isFinite(heights[i] + vertical[i] + targets[i]))
    )
      throw Error('Invalid mass height or vertical support.');
    const ratio = (heights[i] * fps * fps) / vertical[i];
    const left = i > 0 ? -ratio : 0,
      right = i + 1 < n ? -ratio : 0;
    const diagonal = 1 - left - right - left * (upper[i - 1] ?? 0);
    upper[i] = right / diagonal;
    solution[i] = (targets[i] - left * (solution[i - 1] ?? 0)) / diagonal;
  }
  for (let i = n - 2; i >= 0; i--) solution[i] -= upper[i] * solution[i + 1];
  return solution;
}

export function ballistic(a: Vector3, b: Vector3, seconds: number, t: number, g: number) {
  const p = a.clone().lerp(b, t);
  p.y += 0.5 * g * seconds ** 2 * t * (1 - t);
  return p;
}

/** Recover a free centre-of-mass path with fixed entry and exit positions.
 * For fixed forces, summing the second differences twice gives a particular
 * solution. A linear drift satisfies both endpoints without changing forces.
 * Iterate only the relative-air term. Angular balance remains independently
 * audited, especially when a force acts away from the centre of mass. */
export function flightPath(
  a: Vector3,
  b: Vector3,
  start: number,
  end: number,
  rate: number,
  cfg: Pick<Settings, 'totalKg' | 'gravityMps2' | 'air' | 'loads'>,
  substeps = 1,
) {
  const n = (end - start) * substeps,
    fps = rate * substeps;
  if (!Number.isInteger(n) || n < 2 || !(fps > 0))
    throw Error('Need an interior sample for flight repair.');
  const path = Array.from({ length: n + 1 }, (_, i) =>
    ballistic(a, b, n / fps, i / n, cfg.gravityMps2),
  );
  const applied = path.map((_, i) => {
    const v = new Vector3(0, -cfg.gravityMps2, 0);
    for (const l of cfg.loads)
      v.addScaledVector(new Vector3(...l.forceN), envelope(l, start + i / substeps) / cfg.totalKg);
    return v;
  });
  for (let pass = 0; pass < 32; pass++) {
    const delta = new Vector3(),
      points = [a.clone(), a.clone()];
    for (let i = 1; i < n; i++) {
      const v = path[i + 1]
        .clone()
        .sub(path[i - 1])
        .multiplyScalar(0.5 * fps);
      const acc = airForce(v, cfg.air, start + i / substeps)
        .divideScalar(cfg.totalKg)
        .add(applied[i]);
      delta.addScaledVector(acc, 1 / (fps * fps));
      points.push(points[i].clone().add(delta));
    }
    const drift = b.clone().sub(points[n]);
    let change = 0;
    for (let i = 1; i < n; i++) {
      const solution = points[i].addScaledVector(drift, i / n);
      change = Math.max(change, solution.distanceTo(path[i]));
      path[i] = solution;
    }
    if (change < 1e-10) return path;
    if (!Number.isFinite(change) || change > 1e5) break;
  }
  throw Error('Free-flight drag solve did not converge. Check forces, mass, duration and wind.');
}

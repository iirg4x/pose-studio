import { MathUtils, Quaternion, Vector3 } from 'three';
import { sample } from '../core/model';
import { position } from './contactGeometry';
import { supportMotion } from './drivenBalance';
import type { Observation } from './motionObservations';
import type { Route } from './overgroundFeet';
import { periodicSupport } from './periodicSupport';
import type { Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import type { PressureSample } from './strideBalance';
import { tangent } from './walkCurve';
import { vec } from './worldTracks';

const { clamp } = MathUtils;

// Divide each row of the vertical-force balance equation by m*h*hz².
// The remaining tridiagonal matrix is symmetric (cyclic for a loop).
// One solve with an impulse at a strike gives the sensitivity of that
// strike to *all* pressure samples, holding the current link motion fixed.
export function pressureInfluence(
  height: number[],
  normal: number[],
  kg: number,
  hz: number,
  at: number,
  cycle: boolean,
) {
  const rhs = normal.map((_, i) => (i === at ? kg * height[i] * hz * hz : 0));
  const response = cycle
    ? periodicSupport(height, normal, rhs, kg, hz, 0)
    : supportMotion(height, normal, rhs, kg, hz);
  const n = normal.length - (cycle ? 1 : 0);
  return Float64Array.from(
    { length: n },
    (_, j) => (response[j] * normal[j]) / (kg * height[j] * hz * hz),
  );
}

// Solve the small positive-definite normal equation in contact space.
// The penalty makes poorly controllable strikes soft targets.
function positiveSolve(A: Float64Array[], values: number[]) {
  const n = A.length;
  const x = values.slice();
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let z = A[i][j];
      for (let k = 0; k < j; k++) z -= A[i][k] * A[j][k];
      A[i][j] = i === j ? Math.sqrt(z) : z / A[j][j];
    }
    for (let j = 0; j < i; j++) x[i] -= A[i][j] * x[j];
    x[i] /= A[i][i];
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) x[i] -= A[j][i] * x[j];
    x[i] /= A[i][i];
  }
  return x;
}

// Horizontal freedom of a roll contact. During double support the pressure
// moves along the line connecting the two active patches. Do not push it
// sideways off either foot or change a loading endpoint into an early step.
function freedom(row: Observation, q: Vector3, axis: Vector3, transfer: number) {
  const z0 = q.dot(axis);
  let low = Infinity,
    high = -Infinity;
  for (const pt of row.support) {
    const projected = pt.dot(axis);
    low = Math.min(low, projected);
    high = Math.max(high, projected);
  }
  const span = high - low;
  const { l, r } = row.supportBySide;
  const double = !!(l.length && r.length);
  if (span < 0.13 || z0 <= low || z0 >= high) return { x: 0, z: 0, min: 0, max: 0, v: 0 };
  const fraction = (z0 - low) / span;
  const room = 4 * fraction * (1 - fraction);
  let x = axis.x,
    z = axis.z;
  if (double) {
    const center = (list: Vector3[]) =>
      list.reduce((a, b) => a.add(b), new Vector3()).multiplyScalar(1 / list.length);
    const line = center(l).sub(center(r));
    const along = line.dot(axis);
    if (Math.abs(along) > 0.12) {
      x = line.x / along;
      z = line.z / along;
    }
  }
  const sigma = double
    ? (0.21 - 0.174 * transfer) * room
    : (0.068 + 0.022 * transfer) * (0.22 + 0.78 * room);
  return {
    x,
    z,
    min: Math.max(-0.16, (low - z0) * 0.78),
    max: Math.min(0.16, (high - z0) * 0.78),
    v: sigma * sigma,
  };
}

export type StrikeTargets = (
  rows: Observation[],
  samples: PressureSample[],
  normal: number[],
  height: number[],
  kg: number,
  hz: number,
) => void;

export function strikeBalance(
  sampler: PoseSampler,
  clip: Clip,
  route: Route,
  sub: number,
): StrikeTargets {
  const p = clip.project;
  const rest = (id: string) => position(sampler.rig.rest.get(id)!.world);
  const strikes = route.steps
    .filter((q) => q.land >= route.offset && q.land < route.offset + p.end && !q.end)
    .map((q) => {
      const f = q.land - route.offset;
      const rootPose = sample(p.tracks.root, f),
        root = vec(rootPose.p),
        heading = new Quaternion(...rootPose.q);
      const leg = (s: Side, deg: number) => {
        const id = s === 'l' ? 'foot_l' : 'foot_r';
        const a = rest('thigh_' + s).distanceTo(rest('calf_' + s));
        const b = rest('calf_' + s).distanceTo(rest(id));
        return {
          side: s,
          ankle: vec(sample(p.tracks[id], f).p).applyQuaternion(heading).add(root),
          lengthSq: a * a + b * b + 2 * a * b * Math.cos(MathUtils.degToRad(deg)),
        };
      };
      const guided = route.rhythm?.transfer ?? 0;
      const roll = route.rhythm?.roll;
      const short = roll ? roll.follow * (1 - roll.reach) : 0;
      const front = leg(q.side, q.start ? 13 : 8 - (1.1 + 0.5 * short) * guided);
      const back = leg(
        q.side === 'l' ? 'r' : 'l',
        19 + guided * (1.6 + 2 * short) + (route.rhythm?.response ?? 0),
      );
      const axis = route.curve ? route.curve.dir(q.toM - 0.5 * route.nominal) : tangent(0);
      return { index: f * sub, front, back, starting: q.start, axis };
    });
  // At contact both ankle positions are known, including the trailing
  // heel and incoming toe lift. Intersect the two leg-reach circles in
  // the sagittal plane. The upper solution gives a compatible pelvis
  // translation for this step. The height solver still enforces reach.
  const goal = (r: Observation, t: (typeof strikes)[number]) => {
    const side = (leg: typeof t.front) => {
      const thigh = r.segments.find((x) => x.id === 'thigh_' + leg.side)!.origin!;
      const v = leg.ankle.clone().sub(thigh);
      const lateral = v.x * t.axis.z - v.z * t.axis.x;
      return { y: v.y, z: v.dot(t.axis), r2: leg.lengthSq - lateral * lateral };
    };
    const a = side(t.back),
      b = side(t.front);
    const dy = b.y - a.y,
      dz = b.z - a.z;
    const d = Math.hypot(dy, dz);
    if (d < 0.12 || dz <= 0) return 0;
    const h = (d * d + a.r2 - b.r2) / (2 * d);
    const up = Math.sqrt(Math.max(0, a.r2 - h * h));
    const z = a.z + (h * dz - up * dy) / d;
    return clamp(z, -0.052, 0.052) * (t.starting ? 0.45 : 1);
  };
  return (rows, samples, normal, height, kg, hz) => {
    const period = route.cycle;
    const n = rows.length - (period ? 1 : 0);
    const shape = Array.from({ length: n }, (_, j) => {
      const target = samples[j].goal;
      const axis = route.curve ? route.curve.dir(route.curve.project(target)) : tangent(0);
      return freedom(rows[j], target, axis, route.rhythm?.transfer ?? 0);
    });
    const J = strikes.map((t) => {
      const row = pressureInfluence(height, normal, kg, hz, t.index, period);
      // Project every local pressure direction into this strike's
      // approach direction, even as the path turns under the body.
      if (route.curve)
        for (let j = 0; j < n; j++) row[j] *= shape[j].x * t.axis.x + shape[j].z * t.axis.z;
      return row;
    });
    const size = strikes.length;
    const gram = Array.from({ length: size }, () => new Float64Array(size));
    for (let i = 0; i < size; i++) {
      for (let k = 0; k <= i; k++) {
        let v = 0;
        for (let j = 0; j < n; j++) v += J[i][j] * J[k][j] * shape[j].v;
        gram[i][k] = v;
      }
      gram[i][i] += (0.000012 * 60) / (hz * (1 + 1.75 * (route.rhythm?.transfer ?? 0)));
    }
    const alpha = positiveSolve(
      gram,
      strikes.map((q) => goal(rows[q.index], q)),
    );
    for (let j = 0; j < n; j++) {
      const { min, max, x, z, v } = shape[j];
      if (!v) continue;
      let d = 0;
      for (let k = 0; k < size; k++) d += alpha[k] * J[k][j];
      const dz = clamp(0.85 * d * v, min, max);
      const shift = (q: Vector3) => {
        q.z += z * dz;
        q.x += x * dz;
      };
      shift(samples[j].goal);
      if (j === 0 && period) shift(samples[n].goal);
    }
  };
}

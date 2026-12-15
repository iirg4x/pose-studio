import { MathUtils, Matrix4, Quaternion, Vector3, Vector4 } from 'three';
import { boneFollowing } from '../core/boneFollowing';
import { controllerConstraints } from '../core/controllerConstraints';
import { evaluate, sample, type Pose } from '../core/model';
import { intervalProducts, keySamples } from './angularBalance';
import { airForce } from './centroidal';
import { orientation } from './contactGeometry';
import type { driveJump } from './forceDrive';
import { Observer, type Observation } from './motionObservations';
import type { Settings } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { arc, smooth, vec } from './worldTracks';

/** Solve a varying-height balance equation with a known rate of change
 * of articulated angular momentum. Use the force form, so zero reaction
 * in free flight is a regular case. The outer boundary velocity is zero. */
export function supportMotion(
  height: number[],
  force: number[],
  rhs: number[],
  mass: number,
  hz: number,
) {
  const count = force.length,
    upper = new Float64Array(count),
    z = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const k = mass * height[i] * hz * hz;
    const a = i > 0 ? -k : 0,
      c = i < count - 1 ? -k : 0;
    const d = force[i] - a - c - a * (upper[i - 1] ?? 0);
    if (!(d > 0 && Number.isFinite(d))) throw Error('Cannot balance this support schedule.');
    upper[i] = c / d;
    z[i] = (rhs[i] - a * (z[i - 1] ?? 0)) / d;
  }
  for (let i = count - 2; i >= 0; i--) z[i] -= upper[i] * z[i + 1];
  return z;
}

/** Find the constant net angular momentum that exactly connects the two
 * grounded endpoint orientations. Each interval is a rotated cross and
 * dot product of a different mass distribution. */
export function freeSpin(rows: Observation[], hz: number) {
  const products = rows.slice(1).map((row, i) => intervalProducts(rows[i], row));
  const terms = products.map(({ h, inertia }) => ({
    r: Math.hypot(h, inertia),
    a: Math.atan2(h, inertia),
  }));
  const angle = (i: number, momentum: number) =>
    Math.asin(MathUtils.clamp(momentum / (hz * terms[i].r), -1, 1)) - terms[i].a;
  let hi = hz * Math.min(...terms.map((t) => t.r)),
    lo = -hi;
  for (let n = 0; n < 45; n++) {
    const mid = (lo + hi) * 0.5;
    const residual = terms.reduce((sum, _, i) => sum + angle(i, mid), 0);
    if (residual > 0) hi = mid;
    else lo = mid;
  }
  const momentum = (lo + hi) * 0.5,
    angles = [0];
  for (let i = 0; i < terms.length; i++) angles.push(angles.at(-1)! + angle(i, momentum));
  if (Math.abs(angles.at(-1)!) > 1e-7) throw Error('The tuck cannot conserve angular momentum.');
  return { momentum, angles };
}

/** Transfer each desired change of angular momentum over nearby loaded
 * frames. Preserve angular impulse and its first moment within each stance.
 * Near release this lets the arms finish their swing without forcing a large
 * tangential reaction from the last, almost unloaded contact. */
export function loadMoments(rate: number[], force: number[], hz: number) {
  const count = rate.length,
    out = rate.map(() => 0);
  const radius = Math.max(3, Math.round(hz * 0.135));
  for (let j = 0; j < count; j++) {
    const cells = [];
    let sum = 0;
    for (let i = Math.max(0, j - radius); i <= Math.min(j + radius, count - 1); i++) {
      const w = force[i] * (1 + Math.cos((Math.PI * (i - j)) / (radius + 1))) ** 2;
      cells.push({ i, w });
      sum += w;
    }
    if (!(sum > 0)) throw Error('No neighbouring contact to carry angular impulse.');
    for (const { i, w } of cells) out[i] += (rate[j] * w) / sum;
  }
  const total = force.reduce((a, b) => a + b, 0);
  const mean = force.reduce((a, x, i) => a + i * x, 0) / total;
  const variance = force.reduce((a, x, i) => a + x * (i - mean) ** 2, 0);
  const travel = rate.reduce((a, x, i) => a + i * (x - out[i]), 0);
  return out.map((v, i) => v + (force[i] * (i - mean) * travel) / variance);
}

/** Project the desired torque onto the available ground shear interval
 * while preserving both its time integral and first moment. Solve two
 * Lagrange multipliers on the unsaturated samples. When no redistribution
 * suffices, retain the original demand so the audit identifies the failure. */
function traction(rate: number[], normal: number[], arm: number[], allow: number[]) {
  let c = 0,
    d = 0;
  for (let pass = 0; pass < 15; pass++) {
    let a = 0,
      b = 0,
      e = 0,
      sum = 0,
      first = 0;
    const corrected = rate.map((r, i) => {
      const w = normal[i],
        x = i / (rate.length - 1) - 0.5;
      const raw = r + w * (c + d * x);
      const limited = MathUtils.clamp(raw, w * (arm[i] - allow[i]), w * (arm[i] + allow[i]));
      sum += r - limited;
      first += x * (r - limited);
      if (limited === raw) {
        a += w;
        b += w * x;
        e += w * x * x;
      }
      return limited;
    });
    if (Math.abs(sum) + Math.abs(first) < 1e-7) return corrected;
    const det = a * e - b * b;
    if (det < 1e-12) break;
    c += (e * sum - b * first) / det;
    d += (a * first - b * sum) / det;
  }
  return rate;
}

/** Solve for hips with the two planted feet held fixed. Recompute inertial
 * loads from the complete rig each pass. An offset of the centre of pressure
 * or an arm swing can both change the fore-aft path during the push. */
export function followImpulse(
  sampler: PoseSampler,
  clip: Clip,
  cfg: Settings,
  sim: ReturnType<typeof driveJump>,
  takeoff: number,
  pressure: number[],
  standing: number,
  feet: { foot_l: Pose; foot_r: Pose }[],
  tuck: number,
) {
  const p = clip.project,
    s = Math.max(2, cfg.substeps),
    hz = p.fps * s,
    m = cfg.totalKg;
  const A = takeoff * s,
    B = sim.land * s,
    N = sim.dense.length;
  const observer = new Observer(sampler, clip, cfg);
  const inverse = orientation(sampler.rig.rest.get('root')!.world).invert();
  const ground = (i: number) => i <= A || i >= B;
  const height = sim.dense.map((r) => standing + r.displacement - cfg.floorY);
  const force = height.map((y, i) => {
    if (!ground(i)) return 0;
    if (!i || i === N - 1) return sim.dense[i].normalN;
    const ay = (height[i - 1] - 2 * y + height[i + 1]) * hz * hz;
    return Math.max(0, m * (cfg.gravityMps2 + ay) - sim.dense[i].dragN);
  });
  const base = sim.dense.map((_, i) => sample(p.tracks.hips, i / s));
  const hips = base.slice();
  // The fresh-clip check guarantees unlayered tracks, no attachments on the
  // body and a stationary, unrotated root until the final flight pass.
  // Cache only invariant inputs. Solve the same Manny IK on every iterate.
  const prepared = base.map((_, i) => ({
    values: evaluate(p, i / s),
    following: boneFollowing(p, i / s),
  }));
  const constraints = controllerConstraints(p);
  const actual = (i: number) => {
    const { values, following } = prepared[i];
    const ankle = (pose: Pose): Pose => ({
      ...pose,
      p: [pose.p[0], pose.p[1] + cfg.floorY, pose.p[2]],
    });
    const input = {
      ...values,
      hips: hips[i],
      foot_l: ankle(feet[i].foot_l),
      foot_r: ankle(feet[i].foot_r),
    };
    sampler.rig.apply(
      input,
      { leg_l: 'ik', leg_r: 'ik', arm_l: 'fk', arm_r: 'fk' },
      following,
      false,
      constraints,
    );
    return observer.capture(i / s, input, false);
  };
  const rows = new Array<Observation>(N);
  // Continue knee extension just after release and start bending before
  // impact. Interpolating ankle height directly is poorly conditioned near
  // straight legs. Fit length from flexion, measured on the solved rig.
  function freeLegs(i: number) {
    const u = (i - A) / (B - A);
    for (const side of ['l', 'r'] as const) {
      const id = side === 'l' ? 'foot_l' : 'foot_r';
      const hip = (j: number) =>
        rows[j].segments.find((link) => link.id === 'thigh_' + side)!.origin!;
      const knee = rows[A].segments.find((link) => link.id === 'calf_' + side)!.origin!;
      const a = knee.distanceTo(hip(A)),
        b = knee.distanceTo(rows[A].feet[side]);
      const bend = (length: number) =>
        Math.acos(MathUtils.clamp((length ** 2 - a * a - b * b) / (2 * a * b), -1, 1));
      const leg = (j: number) => hip(j).distanceTo(rows[j].feet[side]);
      const trail = (t: number) => t * Math.exp(1 - t);
      const initial = bend(leg(A)),
        final = bend(leg(B));
      const phase = MathUtils.lerp(initial, final, smooth(u));
      const apex = bend((leg(A) + leg(B)) * 0.5 - tuck);
      const angle =
        phase +
        (apex - (initial + final) / 2) * arc(u) -
        0.5 * initial * trail((i - A) / (0.05 * hz)) * (1 - smooth(u)) -
        0.25 * final * trail((B - i) / (0.048 * hz)) * smooth(u);
      const target = feet[i][id].p;
      const start = hip(i);
      const dz = target[2] - start.z,
        dx = target[0] - start.x;
      const drop = a * a + b * b + 2 * a * b * Math.cos(angle) - dx * dx - dz * dz;
      if (drop <= 0) throw Error('Cannot reach the requested airborne tuck.');
      target[1] = start.y - cfg.floorY - Math.sqrt(drop);
    }
  }
  const offsets = base.map(() => new Vector3());
  const solve = (i: number, goal: Vector3, precision: number) => {
    const d = offsets[i];
    for (let iter = 0; iter < 14; iter++) {
      hips[i] = { ...base[i], p: d.clone().applyQuaternion(inverse).add(vec(base[i].p)).toArray() };
      rows[i] = actual(i);
      const e = goal.clone().sub(rows[i].com);
      if (e.length() < precision) return;
      d.addScaledVector(e, 1.115);
    }
    if (goal.distanceTo(rows[i].com) > 0.00002)
      throw Error('Unreachable mass centre near frame ' + i / s + '.');
  };
  const axis = new Vector3(1, 0, 0);
  let z = supportMotion(
    height,
    force,
    force.map((n, i) => pressure[i] * n),
    m,
    hz,
  );
  let spin: ReturnType<typeof freeSpin> | undefined;
  let residual = 0;
  let targetRates: number[] = [];
  for (let pass = 0; pass < 8; pass++) {
    const last = pass === 7 || (pass > 1 && residual < 1e-7);
    for (let i = 0; i < N; i++)
      if (ground(i))
        solve(
          i,
          new Vector3(0, height[i] + cfg.floorY, z[i]),
          last ? 1e-9 : Math.max(1e-9, 2e-5 * 0.2 ** pass),
        );
    for (let i = A + 1; i < B; i++) {
      const u = smooth((i - A) / (B - A));
      const d = offsets[A].clone().lerp(offsets[B], u);
      hips[i] = { ...base[i], p: d.applyQuaternion(inverse).add(vec(base[i].p)).toArray() };
      rows[i] = actual(i);
      freeLegs(i);
      rows[i] = actual(i);
    }
    spin = freeSpin(rows.slice(A, B + 1), hz);
    const H = rows
      .slice(1)
      .map((r, j) => (j >= A && j < B ? spin!.momentum : hz * intervalProducts(rows[j], r).h));
    const rates = rows.map((_, i) => ((H[i] ?? 0) - (H[i - 1] ?? 0)) * hz);
    const stance = (start: number, end: number) => {
      const normal = force.slice(start, end);
      const arm = normal.map((_, i) => z[i + start] - pressure[i + start]);
      const allow = normal.map((_, i) => Math.min(0.42, cfg.friction * 0.82) * height[i + start]);
      return traction(loadMoments(rates.slice(start, end), normal, hz), normal, arm, allow);
    };
    targetRates = [...stance(0, A + 1), ...new Array<number>(B - A - 1).fill(0), ...stance(B, N)];
    if (last) break;
    const rhs = rows.map((_, i) => {
      const v = new Vector3(
        0,
        sim.dense[i].velocity,
        ((z[Math.min(N - 1, i + 1)] - z[Math.max(0, i - 1)]) * hz) / 2,
      );
      return pressure[i] * force[i] + targetRates[i] - height[i] * airForce(v, cfg.air).z;
    });
    const next = supportMotion(height, force, rhs, m, hz);
    residual = 0;
    for (let i = 0; i < N; i++) residual = Math.max(residual, Math.abs(next[i] - z[i]));
    z = next;
  }
  if (!spin || !Number.isFinite(residual)) throw Error('No balanced flight.');
  const rest = orientation(sampler.rig.rest.get('pelvis')!.world);
  function matchInterval(i: number, previous: Observation, wanted: number) {
    const goal = new Vector3(0, height[i] + cfg.floorY, z[i]);
    const origin = hips[i],
      turn = rest.clone().invert();
    const evaluate = (d: Vector4) => {
      const q = turn
        .clone()
        .multiply(new Quaternion().setFromAxisAngle(axis, d.w))
        .multiply(rest)
        .multiply(new Quaternion(...origin.q));
      const position = new Vector3(d.x, d.y, d.z).applyQuaternion(inverse).add(vec(origin.p));
      hips[i] = { ...origin, p: position.toArray(), q: q.normalize().toArray() };
      rows[i] = actual(i);
      const e = rows[i].com.clone().sub(goal);
      const lag = intervalProducts(previous, rows[i]).h - wanted / hz;
      return new Vector4(e.x, e.y, e.z, lag / 6);
    };
    const d = new Vector4(0, 0, 0, 0);
    let error = evaluate(d);
    for (let k = 0; k < 6 && error.length() > 2e-9; k++) {
      const jac = new Matrix4(),
        eps = 1e-5;
      for (let j = 0; j < 4; j++) {
        const trial = d.clone().setComponent(j, d.getComponent(j) + eps);
        evaluate(trial)
          .sub(error)
          .multiplyScalar(1 / eps)
          .toArray(jac.elements, 4 * j);
      }
      if (Math.abs(jac.determinant()) < 1e-7) break;
      const step = error.applyMatrix4(jac.invert());
      d.sub(step.multiplyScalar(Math.min(1, 0.25 / step.length())));
      error = evaluate(d);
    }
    if (error.length() > 1e-6 || Math.abs(d.w) > 0.55)
      throw Error('Could not transfer angular momentum at frame ' + i / s + '.');
  }
  for (const [edge, direction] of [
    [A, -1],
    [B, 1],
  ]) {
    let H = spin.momentum;
    for (let j = edge; j + direction >= 0 && j + direction < N; j += direction) {
      H += (direction * targetRates[j]) / hz;
      matchInterval(j + direction, rows[j], direction * H);
    }
  }
  const flight = rows.slice(A, B + 1).map((row, j) => {
    const i = A + j,
      f = i / s;
    const old = sample(p.tracks.root, f);
    const r = new Quaternion().setFromAxisAngle(axis, spin!.angles[j]);
    const offset = row.com.clone().sub(vec(old.p)).applyQuaternion(r);
    const target = new Vector3(0, height[i] + cfg.floorY, z[i]);
    const pose: Pose =
      !j || i === B
        ? old
        : {
            ...old,
            p: target.sub(offset).toArray(),
            q: r.multiply(new Quaternion(...old.q)).toArray(),
          };
    return { id: 'root' as const, f, pose };
  });
  keySamples(
    clip,
    hips.map((pose, i) => ({ id: 'hips', f: i / s, pose })),
    s,
  );
  for (const id of ['foot_l', 'foot_r'] as const)
    keySamples(
      clip,
      feet.map((pair, i) => ({ id, f: i / s, pose: pair[id] })),
      s,
    );
  keySamples(clip, flight, s);
  return { momentum: spin.momentum, residual };
}

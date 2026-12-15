import { MathUtils, Quaternion, Vector3 } from 'three';
import { isFollower, limitsForBone, type BoneLimit } from '../core/boneLimits';
import { BONE_CONTROLS, CONTROLS } from '../core/controls';
import { limbMode, type ControlId, type Project } from '../core/model';
import type { MannyRig } from '../scene/rig';

const controls = new Map(BONE_CONTROLS.map((id) => [CONTROLS[id].bone!, id]));
controls.set('root', 'root');
const xAxis = new Vector3(1, 0, 0),
  up = new Vector3(0, 1, 0);
const { degToRad, radToDeg } = MathUtils;
const round = (value: number) => Number(value.toFixed(6));
export const tolerance = 0.0001;

/** Unit-inertia damped angular joint. Integrate a piecewise linear target exactly.
 * Dynamics are in seconds. A periodic input contains one copy of the seam.
 * Settle the state (angle AND velocity) before measuring the repeating cycle. */
export function jointResponse(
  targets: readonly number[],
  fps: number,
  frequency: number,
  damping: number,
  periodic = false,
) {
  if (
    !targets.length ||
    !targets.every(Number.isFinite) ||
    !(fps > 0 && Number.isFinite(fps)) ||
    !(frequency > 0 && Number.isFinite(frequency)) ||
    !(damping > 0 && damping < 1)
  )
    throw Error('Invalid joint response inputs.');
  const dt = 1 / fps,
    omega = 2 * Math.PI * frequency,
    k = damping * omega;
  const w = omega * Math.sqrt(1 - damping * damping);
  const decay = Math.exp(-k * dt);
  const c = decay * Math.cos(w * dt),
    s = (decay * Math.sin(w * dt)) / w;
  let position = targets[0],
    velocity = 0;
  function advance(a: number, b: number) {
    const slope = (b - a) * fps,
      lag = (2 * damping * slope) / omega;
    const x = position - a + lag,
      v = velocity - slope;
    position = b - lag + c * x + s * (v + k * x);
    velocity = slope + c * v - s * (omega * omega * x + k * v);
  }
  if (periodic) {
    // Solve the periodic boundary problem with the homogeneous transition
    // over one cycle. This works even for a short loop or a soft joint.
    position = 0;
    const n = targets.length;
    for (let i = 0; i < n; i++) advance(targets[i], targets[(i + 1) % n]);
    const t = n * dt,
      f = Math.exp(-k * t);
    const a = f * Math.cos(w * t),
      b = (f * Math.sin(w * t)) / w;
    const den = (1 - a) ** 2 + (w * b) ** 2;
    const x = position,
      v = velocity;
    position = ((1 - a + k * b) * x + b * v) / den;
    velocity = ((1 - a - k * b) * v - omega * omega * b * x) / den;
  }
  return targets.map((target, i) => {
    if (i) advance(targets[i - 1], target);
    return position;
  });
}

export function effectiveLimits(rig: MannyRig, p: Project) {
  return Object.fromEntries(
    [...rig.bones.keys()].map((bone) => [bone, limitsForBone(bone, p.boneLimits)]),
  );
}

export function driver(p: Project, frame: number, name: string) {
  const id = controls.get(name);
  if (!id) return { control: null, mode: 'derived' as const };
  const limb = CONTROLS[id].limb;
  if (!limb) return { control: id, mode: 'direct' as const };
  const mode = limbMode(p, limb, frame);
  const control =
    mode === 'ik'
      ? (((limb.startsWith('arm') ? 'hand_' : 'foot_') + name.at(-1)) as ControlId)
      : id;
  return { control, mode };
}

export function jointName(name: string) {
  const stem = name.replace(/_[lr]$/, '');
  const labels: Record<string, string> = {
    upperarm: 'shoulder',
    lowerarm: 'elbow',
    hand: 'wrist',
    thigh: 'hip',
    calf: 'knee',
    foot: 'ankle',
    ball: 'toe',
  };
  return labels[stem] ?? stem;
}

/** Separate rotation around the long axis from the direction of the bone.
 * Canonicalize the quaternion so q and -q produce identical results. */
export function decompose(rotation: Quaternion, axis: Vector3) {
  const q = rotation.clone().normalize();
  if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
  const scalar = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  const twist = new Quaternion(axis.x * scalar, axis.y * scalar, axis.z * scalar, q.w);
  if (twist.lengthSq() < 1e-14) twist.identity();
  else twist.normalize();
  const swing = q.multiply(twist.clone().invert()).normalize();
  const v = new Vector3(swing.x, swing.y, swing.z);
  // The swing vector carries its angle in degrees. Its two components in the
  // joint's bend plane distinguish a curl from lateral motion.
  const swingDeg = radToDeg(2 * Math.atan2(v.length(), Math.max(0, swing.w)));
  const twistDeg = radToDeg(
    2 * Math.atan2(twist.x * axis.x + twist.y * axis.y + twist.z * axis.z, twist.w),
  );
  return { swing: v.setLength(swingDeg), twistDeg };
}

export function hinge(rig: MannyRig, name: string) {
  if (!/^(lowerarm|calf)_[lr]$/.test(name)) return { axis: new Vector3(0, 0, 1), offset: 0 };
  const rest = rig.rest.get(name)!;
  const upper = rest.p.clone().normalize().applyQuaternion(rest.q.clone().normalize().invert());
  const lower = rig.rest
    .get((name.startsWith('calf') ? 'foot_' : 'hand_') + name.at(-1))!
    .p.clone()
    .normalize();
  const axis = upper.clone().cross(lower);
  axis.x = 0;
  if (axis.lengthSq() < 1e-12) axis.set(0, 0, 1);
  return { axis: axis.normalize(), offset: radToDeg(upper.angleTo(lower)) };
}

interface BoneIssue {
  kind: 'bone';
  id: string;
  bone: string;
  joint: string;
  side: string;
  frame: number;
  mode: string;
  control: ControlId | null;
  rule: string;
  measuredDeg: number | null;
  limitDeg: number | null;
  excessDeg: number | null;
  measuredPct?: number;
  limitPct?: number;
  measuredMm?: number;
  limitMm?: number;
}

/** Inspect the actual solved local transform. A projected rotation is only a
 * proposal for an explicit fix, never a constraint on normal editing. */
export function inspectBone(
  rig: MannyRig,
  p: Project,
  frame: number,
  name: string,
  limit: BoneLimit,
) {
  const bone = rig.bones.get(name);
  if (!bone) throw Error('Unknown bone: ' + name);
  const rest = rig.rest.get(name)!;
  const { control, mode } = driver(p, frame, name);
  const side = name.endsWith('_l') ? 'left' : name.endsWith('_r') ? 'right' : 'center';
  const failures: BoneIssue[] = [];
  const metrics: Record<string, number> = {};
  const issue = (rule: string, value: number, bound: number) => {
    if (!limit.enabled) return;
    const angular = rule.endsWith('Deg');
    failures.push({
      kind: 'bone',
      id: name,
      bone: name,
      joint: jointName(name),
      side,
      frame,
      mode,
      control,
      rule,
      measuredDeg: angular ? round(value) : null,
      limitDeg: angular ? bound : null,
      excessDeg: angular ? round(Math.abs(value - bound)) : null,
      ...(rule === 'maxLengthChangePct' ? { measuredPct: round(value), limitPct: bound } : {}),
      ...(rule === 'maxDriftMm' ? { measuredMm: round(value), limitMm: bound } : {}),
    });
  };
  const check = (rule: keyof BoneLimit, value: number) => {
    const bound = limit[rule];
    if (typeof bound !== 'number') return value;
    const minimum = rule.startsWith('min');
    if (minimum ? value < bound - tolerance : value > bound + tolerance) {
      issue(rule, value, bound);
      return bound;
    }
    return value;
  };
  const rotation = bone.quaternion.clone().normalize();
  const base = rest.q.clone().normalize();
  const delta = base.clone().invert().multiply(rotation);
  let desired: Quaternion | undefined, position: Vector3 | undefined;
  if (limit.maxDeviationDeg !== undefined) {
    const target = isFollower(name) ? rig.bones.get(name.slice(3)) : undefined;
    const deviation = target
      ? bone
          .getWorldQuaternion(new Quaternion())
          .normalize()
          .angleTo(target.getWorldQuaternion(new Quaternion()).normalize())
      : delta.angleTo(new Quaternion());
    metrics.deviationDeg = round(radToDeg(deviation));
    check('maxDeviationDeg', metrics.deviationDeg);
    const drift = target
      ? bone.getWorldPosition(new Vector3()).distanceTo(target.getWorldPosition(new Vector3()))
      : bone
          .getWorldPosition(new Vector3())
          .distanceTo(rest.p.clone().applyMatrix4(bone.parent!.matrixWorld));
    metrics.driftMm = round(1000 * drift);
    check('maxDriftMm', metrics.driftMm);
  } else {
    const root = name === 'root';
    const axis = root ? up : xAxis;
    if (root) {
      const restWorld = new Quaternion();
      rest.world.decompose(new Vector3(), restWorld, new Vector3());
      delta
        .copy(bone.getWorldQuaternion(new Quaternion()))
        .multiply(restWorld.normalize().invert())
        .normalize();
    }
    const { swing, twistDeg } = decompose(delta, axis);
    metrics.swingDeg = round(swing.length());
    metrics.twistDeg = round(Math.abs(twistDeg));
    const twist = Math.sign(twistDeg) * check('maxTwistDeg', Math.abs(twistDeg));
    // IK pole orientation belongs to the solver. The actual elbow/knee angle is
    // checked separately in either mode, independent of the solver's bend plane.
    if (limit.minFlexDeg !== undefined && mode !== 'ik') {
      const { axis: normal, offset } = hinge(rig, name);
      const across = xAxis.clone().cross(normal);
      const flex = swing.dot(normal) + offset,
        lateral = swing.dot(across);
      metrics.flexDeg = round(flex);
      metrics.splayDeg = round(Math.abs(lateral));
      const clamped = check('maxFlexDeg', check('minFlexDeg', flex));
      const splay = Math.sign(lateral) * check('maxSplayDeg', Math.abs(lateral));
      swing
        .copy(normal)
        .multiplyScalar(clamped - offset)
        .addScaledVector(across, splay);
    }
    check('maxSwingDeg', metrics.swingDeg);
    if (failures.length) {
      const angle = Math.min(limit.maxSwingDeg ?? 180, swing.length());
      desired = new Quaternion()
        .setFromAxisAngle(swing.normalize(), degToRad(angle))
        .multiply(new Quaternion().setFromAxisAngle(axis, degToRad(twist)))
        .normalize();
      if (!root) desired.premultiply(base);
    }
    if (limit.maxLengthChangePct !== undefined) {
      const reference =
        control && name.startsWith('clavicle_') ? rig.offsetPositionBase(control) : rest.p;
      const length = reference.length();
      if (length > 1e-8) {
        const change = Math.abs(bone.position.length() / length - 1) * 100;
        metrics.lengthChangePct = round(change);
        const resize = check('maxLengthChangePct', change) !== change;
        // Translation can dislocate a bone sideways while preserving its
        // length and quaternion. The parent space removes normal articulation.
        if (bone.position.lengthSq() > 1e-14) {
          const angle = radToDeg(reference.angleTo(bone.position));
          metrics.offsetDeg = round(angle);
          if (check('maxOffsetDeg', angle) !== angle) position = reference.clone();
        }
        if (resize && !position)
          position =
            bone.position.lengthSq() < 1e-14
              ? reference.clone()
              : bone.position.clone().setLength(length);
      }
    }
  }
  return { control, mode, metrics, failures, desired, position };
}

/** Free angular response around a moving joint, with quadratic rotational
 * drag. Integrate torque in the joint's tangent space, not three Euler curves.
 * A moving joint has a velocity at reversal and can carry past its target. */
export function angularResponse(
  targets: Quaternion[],
  fps: number,
  hz: number,
  damping: number,
  drag: number,
  loop = false,
) {
  if (!targets.length || !(fps > 0 && hz > 0 && damping > 0 && drag >= 0))
    throw Error('Invalid angular drive.');
  const q = targets[0].clone().normalize(),
    velocity = new Vector3();
  const omega = 2 * Math.PI * hz;
  const steps = Math.max(6, Math.ceil((omega * 9) / fps)),
    dt = 1 / (steps * fps);
  const desired = new Quaternion(),
    error = new Quaternion(),
    motor = new Vector3(),
    change = new Quaternion();
  function move(a: Quaternion, b: Quaternion) {
    for (let i = 0; i < steps; i++) {
      desired.slerpQuaternions(a, b, (i + 0.5) / steps);
      error.copy(q).invert().premultiply(desired).normalize();
      const sign = error.w < 0 ? -1 : 1;
      motor.set(error.x, error.y, error.z).multiplyScalar(sign);
      const length = motor.length();
      if (length > 1e-10)
        motor.multiplyScalar((2 * Math.atan2(length, Math.abs(error.w))) / length);
      // Implicit velocity damping keeps the motor stable across display rates.
      velocity
        .addScaledVector(motor, omega * omega * dt)
        .divideScalar(1 + (2 * damping * omega + drag * velocity.length()) * dt);
      const speed = velocity.length();
      if (speed > 1e-9) {
        const half = dt * speed * 0.5,
          k = Math.sin(half) / speed;
        q.premultiply(
          change.set(velocity.x * k, velocity.y * k, velocity.z * k, Math.cos(half)),
        ).normalize();
      }
    }
  }
  if (loop) {
    const passes = Math.ceil((21 * fps) / (omega * damping * targets.length)) + 1;
    for (let j = 0; j < passes; j++) {
      for (let i = 0; i < targets.length; i++) move(targets[i], targets[(i + 1) % targets.length]);
    }
  }
  return targets.map((target, i) => {
    if (i > 0) move(targets[i - 1], target);
    return q.clone();
  });
}

/** Balance the lateral centre of mass over the support path. Discretise
 * x'' = g/h (x - COP). In flight the mass travels without lateral force.
 * Solve the banded system in both directions. A periodic boundary shares
 * a single seam value, while a linear take starts and ends at rest. */
export function supportedPath(
  centers: number[],
  loads: number[],
  fps: number,
  height: number,
  loop: boolean,
) {
  const n = centers.length;
  if (n < 2 || n !== loads.length || !(height > 0) || !(fps > 0))
    throw Error('Invalid support path.');
  if (loads.every((v) => v === 0)) return centers.slice();
  const k = 9.81 / (height * fps * fps);
  // Eliminate rows 1..n-1 symbolically as x[i]=b[i]+c[i]*x[0].
  const d = new Float64Array(n),
    b = new Float64Array(n),
    c = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const gain = k * loads[i],
      last = i === n - 1;
    d[i] = 1 / (2 + gain - (last && !loop ? 1 : 0) - d[i - 1]);
    b[i] = (gain * centers[i] + b[i - 1]) * d[i];
    c[i] = ((i === 1 ? 1 : 0) + (last && loop ? 1 : 0) + c[i - 1]) * d[i];
  }
  for (let i = n - 2; i >= 1; i--) {
    b[i] += d[i] * b[i + 1];
    c[i] += d[i] * c[i + 1];
  }
  const q = k * loads[0];
  const first =
    (q * centers[0] + b[1] + (loop ? b[n - 1] : 0)) / (1 + q - c[1] + (loop ? 1 - c[n - 1] : 0));
  return centers.map((_, i) => (i ? b[i] + c[i] * first : first));
}

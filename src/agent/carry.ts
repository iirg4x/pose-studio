import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { sample, type V3 } from '../core/model';
import type { Staging } from './bodyAuthoring';
import { keySamples } from './angularBalance';
import { orientation, round } from './contactGeometry';
import { jointResponse } from './physics';
import { range, shape, sides, type Payload, type Settings, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { overgroundRanges } from './walkRhythm';
import { tangent, leftOf } from './walkCurve';

export interface Carry {
  side: Side;
  massKg: number;
}
export const caseSize: V3 = [0.132, 0.296, 0.424];
export const handleHeight = 0.222;
export const caseGrip = [0.53, 0.76, 0.82, 0.84, 0.88] as const;
const { degToRad, radToDeg, clamp } = MathUtils;
export function checkCarry(c: Carry) {
  shape(c, ['side', 'massKg']);
  if (!sides.includes(c.side)) throw Error('Choose l or r for the carrying hand.');
  range(c.massKg, 'case mass in kg', ...overgroundRanges.carry.massKg);
}

// The handle runs across the curled middle and ring fingers. Manny's
// mirrored hand axes have opposite signs. Build a proper rotation for
// each hand, keeping the case's local Y up and its long axis along Z.
export function gripFrame(side: Side) {
  const sign = side === 'l' ? 1 : -1;
  const grip = new Vector3(0.075, 0.018, 0.003).multiplyScalar(sign);
  const up = new Vector3(-sign, 0, -0.19 * sign).normalize();
  const forward = new Vector3(0.19 * sign, 0, -sign).normalize();
  const x = up.clone().cross(forward).normalize();
  const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, up, forward));
  const center = grip.clone().addScaledVector(up, -handleHeight);
  return { grip, center, q };
}
export function carryLoad(c: Carry): Payload {
  const { center, q } = gripFrame(c.side);
  return {
    body: 'hand_' + c.side,
    massKg: c.massKg,
    offset: center.toArray(),
    box: {
      sizeM: [...caseSize],
      rotation: q.toArray(),
      handle: { center: [0, handleHeight, 0], spanM: 0.12, radiusM: 0.0125 },
    },
  };
}

function response(values: number[], fps: number, hz: number, zeta: number, loop: boolean) {
  if (!loop) return jointResponse(values, fps, hz, zeta);
  const r = jointResponse(values.slice(0, -1), fps, hz, zeta, true);
  return [...r, r[0]];
}

// Reduce loaded-side excursion, leave the other arm free, and counter
// the external moment at the lumbar region. The pressure solve below
// shifts the whole mass, including the case, onto the planted foot.
export function stageCarry(rows: Staging[], c: Carry, cfg: Settings, fps: number, cycle: boolean) {
  const { side, massKg: m } = c,
    sign = side === 'l' ? 1 : -1;
  const ratio = m / cfg.massKg,
    load = m / (m + 4);
  const bank = sign * radToDeg(Math.atan(0.68 * ratio));
  const muscle = 42,
    lever = 0.807;
  const inertia =
    cfg.massKg * 0.0065 + m * (lever ** 2 + (caseSize[1] ** 2 + caseSize[2] ** 2) / 12);
  const gravity = (cfg.massKg * 0.013 + m * lever) * cfg.gravityMps2;
  const wn = Math.sqrt((gravity + muscle) / inertia);
  const swing = response(
    rows.map((r) => ((r.swing[side] + 6) * 0.95 * muscle) / (muscle + gravity)),
    fps,
    wn / (2 * Math.PI),
    0.6,
    cycle,
  );
  for (const [i, r] of rows.entries()) {
    const bend = 14.5 - 5 * load + 0.043 * (r.bend[side] - 22);
    r.bend[side] = bend;
    r.swing[side] = -0.48 * bend + swing[i];
    r.spread![side] = 14.2 + 0.48 * Math.abs(r.hipBank) + 0.62 * Math.abs(bank);
    r.armPlane![side] = -19;
    r.carry = { side, dropDeg: 1.2 + 3.1 * load, grip: caseGrip.slice() };
    const share = [0.13, 0.22, 0.28, 0.23, 0.14];
    r.vertebrae!.forEach((q, j) => {
      q[2] += bank * share[j];
    });
    r.gaze![2] -= bank * 0.89;
  }
}

// Solve a compliant wrist around the handle. The forcing term is the
// acceleration of the moving grasp and the parallel-axis inertia uses
// the actual mass, depth and length of the carried box. Filtering is in
// seconds, so changing the display frame rate retains the response.
export function fitGrip(
  sampler: PoseSampler,
  clip: Clip,
  rows: Staging[],
  c: Carry,
  cfg: Settings,
  sub: number,
  travel?: Vector3,
) {
  const { project: p } = clip,
    { side, massKg: m } = c,
    sign = side === 'l' ? 1 : -1;
  const { grip, q } = gripFrame(side);
  const id = side === 'l' ? 'wrist_l' : 'wrist_r',
    hand = 'hand_' + side;
  const hz = p.fps * sub,
    n = p.end * sub;
  const source = Array.from({ length: n + 1 }, (_, i) => {
    const f = i / sub;
    sampler.solve(clip, f);
    const matrix = sampler.rig.bones.get(hand)!.matrixWorld;
    const yaw = MathUtils.lerp(
      rows[Math.floor(f)].rootYaw ?? 0,
      rows[Math.ceil(f)].rootYaw ?? 0,
      f - Math.floor(f),
    );
    return {
      p: grip.clone().applyMatrix4(matrix),
      world: orientation(matrix),
      pose: sample(p.tracks[id], f),
      yaw,
    };
  });
  const span = Math.max(1, Math.round(0.075 * hz));
  const at = (j: number) => {
    if (!travel) return source[clamp(j, 0, n)].p.clone();
    return source[MathUtils.euclideanModulo(j, n)].p
      .clone()
      .addScaledVector(travel, Math.floor(j / n));
  };
  const acc = source.map((_, i) =>
    at(i + span)
      .add(at(i - span))
      .addScaledVector(at(i), -2)
      .multiplyScalar((hz / span) ** 2),
  );
  const dynamics = (lateral: boolean) => {
    const d = handleHeight;
    const inertia = m * (d * d + (caseSize[1] ** 2 + caseSize[lateral ? 0 : 2] ** 2) / 12);
    const k = m * d * cfg.gravityMps2 + (lateral ? 28 : 8);
    const drive = acc.map((a, i) => {
      const yaw = source[i].yaw;
      const acceleration = lateral ? -a.dot(leftOf(yaw)) : a.dot(tangent(yaw));
      return Math.atan((m * d * acceleration) / k);
    });
    return response(
      drive,
      hz,
      Math.sqrt(k / inertia) / (2 * Math.PI),
      lateral ? 0.87 : 0.58,
      !!travel,
    );
  };
  const pitch = dynamics(false),
    bank = dynamics(true);
  const target: Parameters<typeof keySamples>[1] = source.map(({ world, pose, yaw }, i) => {
    const caseQ = new Quaternion().setFromEuler(
      new Euler(pitch[i], degToRad(yaw - sign * 2.8), bank[i] + sign * degToRad(1.5), 'YXZ'),
    );
    const desired = caseQ.multiply(q.clone().invert());
    const local = new Quaternion(...pose.q)
      .multiply(world.clone().invert())
      .multiply(desired)
      .normalize();
    return { id, f: i / sub, pose: { ...pose, q: local.toArray() } };
  });
  keySamples(clip, target, sub, 'rotation');
  return {
    side,
    massKg: m,
    body: hand,
    sizeM: [...caseSize],
    peakSwingDeg: round(radToDeg(pitch.reduce((v, x) => Math.max(v, Math.abs(x)), 0))),
  };
}

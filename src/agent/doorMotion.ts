import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { V3 } from '../core/model';
import type { Side } from './physicalModel';
import { smooth } from './worldTracks';

export const doorIds = {
  jamb: 'prop:door_frame',
  panel: 'prop:door_leaf',
  handle: 'prop:door_lever',
} as const;
export const leverArm = 0.081,
  spindleInset = 0.089,
  leverDepth = 0.112;
export const doorHeight = 2.085,
  leverRadius = 0.01;
export const railHalf = 0.085 - leverRadius;
export const doorRanges = {
  widthM: [0.9, 1.08],
  handleHeightM: [0.99, 1.15],
  massKg: [8, 38],
  openDeg: [75, 94],
  latchDeg: [14, 29],
  dampingPerS: [0.66, 1.18],
  minimumFps: 24,
} as const;
export interface Door {
  side: Side;
  hinge: V3;
  widthM: number;
  handleHeightM: number;
  massKg: number;
  openDeg: number;
  latchDeg: number;
  dampingPerS: number;
  touch: number;
  unlock: number;
  release: number;
}
const up = new Vector3(0, 1, 0),
  normal = new Vector3(0, 0, 1);
export const edgeSign = (side: Side) => (side === 'r' ? -1 : 1);

/** Solve I θ'' + b θ' + τc = τhand analytically. The hand ramps
 * pressure into a pulse, releases completely, then the leaf coasts
 * against viscous and dry hinge friction until its first zero speed.
 * Fit the pulse amplitude to the requested final opening, never the
 * pose of the hand. The same law is evaluated between exported keys. */
export function doorMotion(door: Door, fps: number) {
  const { touch, unlock, release, widthM, massKg, side, handleHeightM } = door;
  const duration = (release - unlock) / fps;
  const c = door.dampingPerS,
    a = 0.355;
  const inertia = (massKg * widthM ** 2) / 3;
  const dryNm = inertia * a,
    dampingNms = c * inertia;
  const sign = edgeSign(side);
  const hinge = new Vector3(...door.hinge);
  const latchSpring = 2.25;
  const wave = Math.PI / duration;
  function push(t: number, amp: number) {
    const decay = Math.exp(-c * t);
    const filtered = (k: number) =>
      (c * Math.cos(k * t) + k * Math.sin(k * t) - c * decay) / (c * c + k * k);
    const speed = 0.5 * ((amp - a) * filtered(0) - amp * filtered(2 * wave) + a * filtered(wave));
    const integral =
      0.5 *
      ((amp - a) * t -
        (amp * Math.sin(2 * wave * t)) / (2 * wave) +
        (a * Math.sin(wave * t)) / wave);
    return { speed, angle: (integral - speed) / c };
  }
  const stopAfter = (v: number) => Math.log1p((c * Math.max(0, v)) / a) / c;
  const coast = (v: number, t: number) => ((v + a / c) * -Math.expm1(-c * t)) / c - (a * t) / c;
  let low = 0,
    high = 200;
  for (let i = 0; i < 48; i++) {
    const amp = (low + high) / 2;
    const q = push(duration, amp);
    if (q.angle + coast(q.speed, stopAfter(q.speed)) < MathUtils.degToRad(door.openDeg)) low = amp;
    else high = amp;
  }
  const amp = (low + high) / 2;
  const out = push(duration, amp);
  const stop = stopAfter(out.speed);
  const stopFrame = release + stop * fps;
  function sample(f: number) {
    const t = (f - unlock) / fps;
    const time = MathUtils.clamp(t, 0, duration);
    const free = MathUtils.clamp(t - duration, 0, stop);
    const { speed: v, angle: start } = t >= duration ? out : push(time, amp);
    const angle = start + coast(v, free);
    const speed = t >= duration + stop ? 0 : Math.max(0, (v + a / c) * Math.exp(-c * free) - a / c);
    const load = smooth(MathUtils.clamp((f - touch) / (unlock - touch), 0, 1));
    // First depress the sprung lever, then follow its return once the
    // latch has cleared the jamb. The hand releases a moving handle.
    const latch =
      MathUtils.degToRad(door.latchDeg) *
      load *
      (1 - smooth(MathUtils.clamp((time / duration - 0.31) / 0.66, 0, 1)));
    const drive =
      t < 0
        ? a * load
        : t >= duration
          ? 0
          : amp * Math.sin(time * wave) ** 2 + 0.5 * a * (1 + Math.cos(time * wave));
    const torqueNm = drive * inertia;
    const reach = widthM - spindleInset - leverArm * Math.cos(latch);
    const pushN = torqueNm / reach;
    const downN = (latchSpring * latch) / (leverArm * Math.cos(latch));
    const motion = new Quaternion().setFromAxisAngle(up, -sign * angle);
    const lever = motion.clone().multiply(new Quaternion().setFromAxisAngle(normal, sign * latch));
    const center = new Vector3(sign * (widthM - spindleInset), handleHeightM, -leverDepth)
      .applyQuaternion(motion)
      .add(hinge)
      .add(new Vector3(-sign * leverArm, 0, 0).applyQuaternion(lever));
    const reaction = new Vector3(0, downN, -pushN).applyQuaternion(motion);
    return { angle, speed, latch, torqueNm, pushN, downN, motion, lever, center, reaction };
  }
  const releaseHandleMps = out.speed * Math.hypot(widthM - spindleInset - leverArm, leverDepth);
  return {
    sample,
    stopFrame,
    hinge,
    inertia,
    dryNm,
    dampingNms,
    latchSpring,
    releaseSpeed: out.speed,
    releaseHandleMps,
  };
}

/** Express the bar as the same local grip frame used by the case.
 * Its axis runs across the fingers while the wrist approaches from
 * the near side of the panel with a small extension. */
export function leverGripBasis(side: Side, extensionDeg: number) {
  const across = new Vector3(-edgeSign(side), 0, 0);
  const along = new Vector3(0, 0, -1).applyAxisAngle(
    new Vector3(1, 0, 0),
    MathUtils.degToRad(extensionDeg),
  );
  return new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(along.clone().cross(across), along, across),
  );
}

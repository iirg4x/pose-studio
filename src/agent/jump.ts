import { MathUtils, Vector3 } from 'three';
import { solveJump } from './angularBalance';
import { pushOff } from './drivenJump';
import type { DriveOptions } from './forceDrive';
import {
  blockBody,
  flat,
  footprint,
  initializeBody,
  setContacts,
  type Staging,
} from './bodyAuthoring';
import { round } from './contactGeometry';
import { physicalSettings, range, sides, type Contact } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { observations } from './stabilize';
import { arc, smooth } from './worldTracks';

export type JumpOptions = DriveOptions | TimedJumpOptions;
interface TimedJumpOptions {
  takeoff: number;
  land: number;
  tuck?: number;
  stanceWidth?: number;
}

/** Quintic with zero initial velocity/acceleration, and a specified end
 * displacement, velocity and acceleration. Reverse it for landing absorption. */
export function launchHeight(t: number, seconds: number, dy: number, v: number, g: number) {
  const u = v * seconds,
    a = -g * seconds ** 2;
  return (
    t ** 3 * (10 * dy - 4 * u + a / 2 + t * (-15 * dy + 7 * u - a + t * (6 * dy - 3 * u + a / 2)))
  );
}

export function jump(sampler: PoseSampler, clip: Clip, options: JumpOptions) {
  if ('impulseNs' in options) {
    if ('land' in options) throw Error('Flight time follows the impulse. Omit land.');
    return pushOff(sampler, clip, options);
  }
  if (['loadSeconds', 'dampingNsPm', 'stiffnessNpm'].some((id) => id in options))
    throw Error('A force-driven jump needs impulseNs.');
  const { cfg: initial, shoes } = initializeBody(sampler, clip);
  const { takeoff: a, land: b, tuck = 0.064, stanceWidth = 0.244 } = options;
  const p = clip.project,
    { fps, end } = p;
  const g = initial.gravityMps2,
    ground = initial.floorY;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 4 || b - a < 4 || end - b < 4)
    throw Error('Give crouch, free flight and landing at least four frames each.');
  range(tuck, 'tuck', 0, 0.25);
  range(stanceWidth, 'stanceWidth', 0.16, 0.5);
  const duration = (b - a) / fps,
    launchSpeed = (g * duration) / 2;
  const lead = Math.min(a, Math.round(fps * 0.53));
  const settle = Math.min(end - b, Math.round(fps * 0.58));
  const contacts: Contact[] = [];
  const marks = {
    l: footprint('l', ground, stanceWidth / 2),
    r: footprint('r', ground, stanceWidth / 2),
  };
  for (const s of sides)
    for (const [from, to] of [
      [0, a],
      [b, end],
    ])
      contacts.push({
        effector: s === 'l' ? 'foot_l' : 'foot_r',
        from,
        to,
        target: marks[s].toArray(),
      });
  setContacts(p, contacts);
  const cfg = physicalSettings(sampler, clip, p.physicalModel!);
  if (cfg.loads.some((l) => l.to > a && l.from < b))
    throw Error('A gravity-only jump cannot include an external force in flight.');
  const timing = (i: number) => {
    const take = i <= a;
    const time = take ? lead : settle;
    const t = MathUtils.clamp(1 - (take ? a - i : i - b) / time, 0, 1);
    const air = i > a && i < b;
    const u = MathUtils.clamp((i - a) / (b - a), 0, 1);
    return { air, u, t, time: time / fps };
  };
  const poses: Staging[] = Array.from({ length: end + 1 }, (_, i) => {
    const { air, u, t, time } = timing(i);
    const compress = arc(t),
      fold = arc(u);
    const launch = smooth(MathUtils.clamp((t - 0.47) / 0.53, 0, 1));
    const arm = -7 - 26 * compress + 56 * launch + 5 * fold;
    const elbow = 24 + 10 * launch + 9 * fold;
    const h = air ? 0.944 : 0.938 + launchHeight(t, time, 0.027, launchSpeed, g) - 0.021 * launch;
    const root = new Vector3(0, ground, 0);
    const feet = (side: 'l' | 'r') => ({
      ...flat(marks[side]),
      lift: tuck * fold,
      pitch: 12 * fold,
    });
    return {
      root,
      pelvis: new Vector3(0, ground + h, 0.025 - 0.106 * compress - 0.015 * fold),
      lean: 3 + 26 * compress + 5 * fold,
      yaw: 0,
      hipYaw: 0,
      bank: 0,
      hipBank: 0,
      swing: { l: arm, r: arm },
      bend: { l: elbow, r: elbow },
      grip: 0.42 + 0.18 * compress,
      feet: { l: feet('l'), r: feet('r') },
    };
  });
  const controls = blockBody(sampler, clip, shoes, poses);
  let rows = observations(sampler, clip, cfg);
  const standing = rows[0].com.y,
    launch = rows[a].com.y;
  const height = (i: number) => {
    const { air, t, time } = timing(i);
    return air ? launch : standing + launchHeight(t, time, launch - standing, launchSpeed, g);
  };
  solveJump(sampler, clip, cfg, a, b, height);
  rows = observations(sampler, clip, cfg);
  return {
    controls,
    contacts,
    takeoff: a,
    land: b,
    airSeconds: round(duration),
    launchMps: round(launchSpeed),
    ballisticRiseM: round((g * duration ** 2) / 8),
    measuredRiseM: round(Math.max(...rows.slice(a, b + 1).map((r) => r.com.y)) - rows[a].com.y),
  };
}

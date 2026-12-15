import { MathUtils, Vector3 } from 'three';
import { sample } from '../core/model';
import {
  blockBody,
  flat,
  footprint,
  initializeBody,
  setContacts,
  shoePose,
  type Staging,
} from './bodyAuthoring';
import { round } from './contactGeometry';
import { followImpulse } from './drivenBalance';
import { driveJump, type DriveOptions } from './forceDrive';
import { physicalSettings, range, sides, type Contact, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { articulate } from './spinalDrive';
import { smoothBodyTracks } from './spline';
import { observations } from './stabilize';
import { arc, smooth } from './worldTracks';

const { clamp, lerp } = MathUtils;
const blend = (t: number) => smooth(clamp(t, 0, 1));

export function pushOff(sampler: PoseSampler, clip: Clip, op: DriveOptions) {
  const p = clip.project,
    { fps, end } = p;
  p.physicalModel = { trunk: 'regional', dynamicsStep: 'sample', ...p.physicalModel };
  const { cfg: initial, shoes } = initializeBody(sampler, clip);
  if (initial.loads.length || initial.payloads.length)
    throw Error('Use an unloaded, symmetric body for an impulse jump.');
  const s = Math.max(2, initial.substeps);
  const sim = driveJump(initial, fps, end, op, s);
  const { takeoff: a, tuck = 0.065, stanceWidth = 0.254, loadSeconds = 0.64 } = op;
  const { land: b } = sim,
    ground = initial.floorY;
  range(tuck, 'tuck', 0, 0.25);
  range(stanceWidth, 'stanceWidth', 0.16, 0.5);
  const marks = {
    l: footprint('l', ground, stanceWidth / 2),
    r: footprint('r', ground, stanceWidth / 2),
  };
  const contacts: Contact[] = [];
  for (const side of sides)
    for (const [from, to] of [
      [0, a],
      [b, end],
    ])
      contacts.push({
        effector: side === 'l' ? 'foot_l' : 'foot_r',
        from,
        to,
        patch: 'roll',
        target: marks[side].toArray(),
      });
  setContacts(p, contacts);
  const cfg = physicalSettings(sampler, clip, p.physicalModel!);
  const pushTime = Math.max(2, Math.round(0.1 * fps)),
    brakeTime = Math.max(2, Math.round(0.09 * fps));
  const launchPitch = 21,
    catchPitch = clamp(20 + (sim.rows[b].displacement - 0.069) * 250, 11, 29);
  const ankle = (side: Side, deg: number) =>
    -shoes[side].toe
      .clone()
      .applyQuaternion(shoes[side].rest)
      .applyAxisAngle(shoes[side].right, MathUtils.degToRad(deg)).y;
  const compress = sim.rows.map((r) => {
    const x = -r.displacement;
    const w = 0.085;
    return x <= -w ? 0 : x >= w ? x : (x + w) ** 2 / (4 * w);
  });
  const dip = (i: number) => {
    let sum = 0,
      total = 0;
    const n = Math.max(1, Math.round(0.075 * fps));
    for (let j = -n; j <= n; j++) {
      const weight = 1 + Math.cos((Math.PI * j) / (n + 1));
      sum += compress[clamp(i + j, 0, end)] * weight;
      total += weight;
    }
    return Math.max(0, (sum / total - 0.02125) * 1.14);
  };
  const plant = (side: Side, i: number) => {
    const t = (i - a) / fps,
      l = (i - b) / fps;
    const air = i > a && i < b,
      u = clamp((i - a) / (b - a), 0, 1);
    const rise = clamp((i - a + pushTime) / pushTime, 0, 1),
      drop = clamp(1 - (i - b) / brakeTime, 0, 1);
    const pitch = air
      ? lerp(launchPitch, catchPitch, blend(u)) +
        14 * (1 - Math.max(0, 1 - t / 0.122) ** 3) * (1 - Math.max(0, 1 + l / 0.15) ** 3)
      : i <= a
        ? launchPitch * rise ** 2
        : catchPitch * drop ** 2;
    return {
      ...flat(marks[side]),
      pitch,
      lift: tuck * arc(u),
      roll: true,
      swingHeight: air
        ? lerp(ankle(side, launchPitch), ankle(side, catchPitch), blend(u))
        : undefined,
    };
  };
  const poses: Staging[] = sim.rows.map((r, i) => {
    const t = (i - a) / fps,
      l = (i - b) / fps;
    const air = i > a && i < b,
      u = clamp((i - a) / (b - a), 0, 1);
    const fold = arc(u);
    const load = i <= a ? dip(i) / -sim.minY : 0;
    const absorb = i >= b ? dip(i) / 0.205 : 0;
    const engagement =
      blend((t + loadSeconds) / (0.45 * loadSeconds)) * (1 - blend((t + 0.33) / 0.32));
    const anticipation =
      blend((t + loadSeconds + 0.08) / 0.2) * (1 - blend((t + loadSeconds - 0.1) / 0.2));
    const swing = blend((t + 0.31) / 0.37) * (1 - blend((u - 0.06) / 0.94));
    const land = blend((u - 0.08) / 0.85) * (1 - blend((l + 0.01) / 0.53));
    const settle = blend((l - 0.24) / 0.21) * (1 - blend((l - 0.44) / 0.34));
    const arm = -7 + 11 * anticipation - 54 * engagement + 124 * swing + 52 * land - 21 * settle;
    const elbow = 20 + 7 * anticipation - 9 * engagement + 9 * swing + 23 * land - 5 * settle;
    const h = 0.949 + (air ? lerp(sim.startY, sim.rows[b].displacement, blend(u)) : r.displacement);
    return {
      root: new Vector3(0, ground, 0),
      pelvis: new Vector3(0, ground + h, 0.024 - 0.13 * load - 0.108 * absorb),
      lean: 3 + 39 * load + 33 * absorb - 4 * swing + 5 * fold + 7 * land,
      hipPitch: 1 + 14 * load + 11 * absorb - 1 * swing + 4 * fold + 2 * land,
      curl: load + 0.97 * absorb + 0.08 * fold,
      yaw: 0,
      hipYaw: 0,
      bank: 0,
      hipBank: 0,
      swing: { l: arm, r: arm },
      bend: { l: elbow, r: elbow },
      grip: 0.36 + 0.28 * engagement + 0.15 * land,
      feet: { l: plant('l', i), r: plant('r', i) },
    };
  });
  articulate(
    poses,
    cfg,
    fps,
    sim.rows.map((r) => new Vector3(0, r.netN / cfg.totalKg, 0)),
  );
  const controls = blockBody(sampler, clip, shoes, poses);
  smoothBodyTracks(p, controls);
  const toe = sides.reduce((sum, side) => {
    const shoe = shoes[side];
    return (
      sum + 0.5 * (shoe.toe.clone().sub(shoe.sole).applyQuaternion(shoe.rest).z + marks[side].z)
    );
  }, 0);
  const pressure = sim.dense.map((r, i) => {
    const f = i / s,
      atToe =
        f <= a
          ? blend(1 - (a - pushTime - f) / (fps * 0.115))
          : blend(1 - (f - b - brakeTime) / (fps * 0.115));
    return lerp(0.035 - (0.026 * Math.max(0, -r.displacement)) / -sim.minY, toe, atToe);
  });
  const standing = observations(sampler, clip, cfg)[0].com.y;
  const feet = sim.dense.map((_, i) => {
    const make = (side: Side) => {
      const { ankle, q } = shoePose(sampler.rig, shoes, side, plant(side, i / s));
      ankle.y -= ground;
      return {
        ...sample(p.tracks[side === 'l' ? 'foot_l' : 'foot_r'], i / s),
        p: ankle.toArray(),
        q: q.toArray(),
      };
    };
    return { foot_l: make('l'), foot_r: make('r') };
  });
  const balance = followImpulse(sampler, clip, cfg, sim, a, pressure, standing, feet, tuck);
  const rows = observations(sampler, clip, cfg);
  const achieved = Math.max(...rows.slice(a, b + 1).map((r) => r.com.y)) - rows[a].com.y;
  return {
    controls,
    contacts,
    takeoff: a,
    land: b,
    airSeconds: round((b - a) / fps),
    launchMps: round(sim.launchV),
    measuredRiseM: round(achieved),
    drive: {
      model: 'ground-impulse-v1',
      integrationHz: sim.hz,
      massKg: cfg.totalKg,
      impulseNs: op.impulseNs,
      airImpulseNs: round(sim.rows[a].airImpulseNs),
      simulatedRiseM: round(sim.rise),
      crossingFrame: round(sim.crossing),
      landingMps: round(sim.rows[b].velocity),
      peakNormalN: round(Math.max(...sim.dense.map((r) => r.normalN))),
      angularMomentumNms: round(balance.momentum),
      balanceChangeMm: round(balance.residual * 1000),
      maxHeightErrorMm: round(
        Math.max(...rows.map((r, i) => Math.abs(r.com.y - standing - sim.rows[i].displacement))) *
          1000,
      ),
    },
  };
}

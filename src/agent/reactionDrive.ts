import { MathUtils, Vector3 } from 'three';
import {
  blockBody,
  flat,
  footprint,
  initializeBody,
  setContacts,
  type Staging,
} from './bodyAuthoring';
import { airForce } from './centroidal';
import { position, round, xyz } from './contactGeometry';
import { massTargets } from './massTargets';
import { jointResponse } from './physics';
import { envelope, range, sides, type Settings } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { articulate } from './spinalDrive';
import { smoothBodyTracks } from './spline';

export interface ReactionOptions {
  posture?: 'ready' | 'upright';
  stanceWidth?: number;
  stagger?: number;
  responseSeconds?: number;
  stiffnessNpm?: number;
  dampingNsPm?: number;
}

/** A compliant, planted stance with delayed active balance. Integrate
 * the body forward from rest. A gust initially pushes the mass downwind.
 * Only the sensed load drives the compensating lean and weight transfer. */
function response(
  sampler: PoseSampler,
  cfg: Settings,
  fps: number,
  end: number,
  op: ReactionOptions,
) {
  const { totalKg: m, gravityMps2: g, air, loads } = cfg;
  const s = Math.max(2, cfg.substeps);
  const k = range(op.stiffnessNpm ?? 2180, 'stance stiffness', 100, 1e5);
  const c = range(op.dampingNsPm ?? 540, 'stance damping', 1, 1e4);
  const tau = range(op.responseSeconds ?? 0.155, 'responseSeconds', 0.03, 1);
  const sub =
    s *
    Math.ceil(Math.max(6, 600 / fps, (12 * Math.sqrt((4 * k) / m)) / fps, (9 * c) / m / fps) / s);
  if (sub > 512) throw Error('Reduce the stance stiffness or raise the frame rate.');
  const hz = sub * fps,
    dt = 1 / hz,
    weight = m * g;
  const center = position(sampler.rig.rest.get('pelvis')!.world);
  const applied = loads.map((l) => {
    const rest = sampler.rig.rest.get(l.body)?.world;
    if (!rest) throw Error('Apply the force to a body bone in a planted take.');
    const arm = new Vector3(...(l.offset ?? [0, 0, 0])).applyMatrix4(rest).sub(center);
    const force = new Vector3(...l.forceN);
    return { l, force, moment: arm.cross(force).add(new Vector3(...(l.torqueNm ?? [0, 0, 0]))) };
  });
  function forces(f: number, x: Vector3, v: Vector3, sensed: Vector3) {
    const drag = airForce(v, air, f),
      force = drag.clone(),
      moment = new Vector3();
    for (const row of applied) {
      const a = envelope(row.l, f);
      force.addScaledVector(row.force, a);
      moment.addScaledVector(row.moment, a);
    }
    const h = Math.hypot(sensed.x, sensed.z) / weight;
    const goal = new Vector3((-0.34 * sensed.x) / weight, -0.39 * h, (-0.22 * sensed.z) / weight);
    const floor = goal
      .sub(x)
      .multiply(new Vector3(k, 3.7 * k, k))
      .addScaledVector(v, -c);
    floor.x -= sensed.x;
    floor.z -= sensed.z;
    floor.y = Math.max(0, weight + floor.y - 0.67 * c * v.y);
    const accel = force.clone().add(floor).divideScalar(m);
    accel.y -= g;
    return { force, moment, accel, drag, floor };
  }
  const x = new Vector3(),
    v = new Vector3(),
    sense = new Vector3(),
    turn = new Vector3();
  const dense = [],
    rows = [],
    impulse = new Vector3();
  for (let i = 0; i <= end * sub; i++) {
    const f = i / sub,
      a = forces(f, x, v, sense);
    if (i % (sub / s) === 0) {
      dense.push({ ...a, x: x.clone(), v: v.clone(), sensed: sense.clone(), turn: turn.clone() });
      if (i % sub === 0) rows.push(dense.at(-1)!);
    }
    if (i === end * sub) break;
    const midV = v.clone().addScaledVector(a.accel, 0.5 * dt);
    const midSense = sense.clone().lerp(a.force, (0.5 * dt) / tau);
    const mid = forces(f + 0.5 / sub, x.clone().addScaledVector(v, 0.5 * dt), midV, midSense);
    x.addScaledVector(midV, dt);
    v.addScaledVector(mid.accel, dt);
    sense.addScaledVector(mid.force.clone().sub(midSense), dt / tau);
    turn.lerp(mid.moment, 1 - Math.exp(-dt / tau));
    impulse.addScaledVector(mid.force, dt);
    if (!Number.isFinite(x.lengthSq()) || x.length() > 0.41 || v.length() > 8)
      throw Error('This load needs a recovery step. Reduce the force or release a foot.');
  }
  return { dense, rows, impulse, hz, k, c, tau, s };
}

export function react(sampler: PoseSampler, clip: Clip, op: ReactionOptions) {
  const p = clip.project;
  p.physicalModel = { trunk: 'regional', dynamicsStep: 'sample', ...p.physicalModel };
  const { cfg, shoes } = initializeBody(sampler, clip);
  const { floorY: floor, totalKg: m, gravityMps2: g } = cfg;
  if (cfg.payloads.length)
    throw Error('A planted response needs a free body. Use an applied load for a sustained force.');
  if (op.posture !== undefined && !['ready', 'upright'].includes(op.posture))
    throw Error('Choose upright or ready for the planted posture.');
  const upright = op.posture === 'upright';
  const width = range(op.stanceWidth ?? (upright ? 0.245 : 0.48), 'stanceWidth', 0.17, 0.65);
  const stagger = range(op.stagger ?? 0.07, 'stagger', -0.35, 0.35);
  const drive = response(sampler, cfg, p.fps, p.end, op);
  // Allow room for the projected horizontal reach of the legs, then
  // leave a little flexion in the supporting knee. The default ready
  // stance retains the lower base used for impacts.
  const elevation = upright
    ? Math.sqrt(0.956 ** 2 - ((width - 0.18) / 2) ** 2 - (0.033 + Math.abs(stagger) / 2) ** 2)
    : 0.913;
  const marks = {
    l: footprint('l', floor, width / 2, 0.072 + stagger / 2),
    r: footprint('r', floor, width / 2, 0.072 - stagger / 2),
  };
  setContacts(
    p,
    sides.map((s) => ({
      effector: s === 'l' ? 'foot_l' : 'foot_r',
      from: 0,
      to: p.end,
      patch: 'sole',
      target: marks[s].toArray(),
    })),
  );
  const poses: Staging[] = drive.rows.map((r) => {
    const a = r.sensed.clone().divideScalar(m * g);
    const moment = r.turn.clone().divideScalar(m * g);
    const side = MathUtils.clamp(a.x / 0.16, -1.5, 1.5);
    const effort = Math.min(1.5, Math.hypot(a.x, a.z) / 0.16 + Math.max(0, -a.y));
    const lean = (upright ? 1.8 : 4) + 10 * effort - 90 * a.z + moment.x * 60;
    const turn = MathUtils.clamp(-17 * side + moment.y * 350, -35, 35);
    const bank = 19.5 * side + moment.z * 40;
    const guardL = Math.max(0, -side),
      guardR = Math.max(0, side);
    return {
      root: new Vector3(),
      pelvis: new Vector3(0, floor + elevation, 0.022).add(r.x),
      feet: {
        l: { ...flat(marks.l), yaw: upright ? 7 : 0 },
        r: { ...flat(marks.r), yaw: upright ? -8 : 0 },
      },
      lean,
      hipPitch: 0.29 * lean,
      curl: 0.36 * effort,
      yaw: turn,
      hipYaw: -0.29 * turn,
      bank,
      hipBank: -0.24 * bank,
      spread: { l: 11 + 22 * effort + 14 * side, r: 11 + 22 * effort - 14 * side },
      swing: {
        l: -9 + 6 * effort - 11 * side + 30 * guardL,
        r: -9 + 6 * effort + 11 * side + 30 * guardR,
      },
      bend: {
        l: 18 + 25 * effort - 14 * side + 54 * guardL,
        r: 18 + 25 * effort + 14 * side + 54 * guardR,
      },
      grip: (upright ? 0.21 : 0.31) + 0.28 * effort,
      ...(upright ? { armPlane: { l: 8, r: 9 }, kneeOut: 0.042 } : {}),
    };
  });
  articulate(
    poses,
    cfg,
    p.fps,
    drive.rows.map((r) => r.accel),
  );
  // Look into the gust. The protective arm has a different response time
  // from the eyes, and both settle later than the wind itself.
  const glance = jointResponse(
    drive.rows.map((r) => MathUtils.clamp(r.sensed.x / (0.16 * m * g), -1, 1)),
    p.fps,
    3.3,
    0.78,
  );
  for (const side of sides) {
    const lift = jointResponse(
      poses.map((q) => q.spread![side]),
      p.fps,
      3.4,
      0.81,
    );
    poses.forEach((q, i) => {
      q.spread![side] = lift[i];
    });
  }
  poses.forEach((q, i) => {
    q.gaze![0] += 6 * Math.abs(glance[i]);
    q.gaze![1] -= 16 * glance[i];
    q.gaze![2] += 0.22 * q.bank;
  });
  const controls = blockBody(sampler, clip, shoes, poses);
  smoothBodyTracks(p, controls);
  const fit = massTargets(sampler, clip, cfg, drive.s);
  const origin = fit.origin.set(0, fit.origin.y, 0.038);
  let error = 0;
  drive.dense.forEach((r, i) => {
    const goal = r.x.clone().add(origin);
    fit.solve(i, goal);
    error = Math.max(error, fit.rows[i].com.distanceTo(goal));
  });
  fit.commit();
  return {
    controls,
    drive: {
      ...(upright ? { posture: op.posture } : {}),
      integrationHz: drive.hz,
      impulseNs: xyz(drive.impulse),
      responseSeconds: drive.tau,
      stiffnessNpm: drive.k,
      dampingNsPm: drive.c,
      peakDragN: round(Math.max(...drive.dense.map((r) => r.drag.length()))),
      maxDisplacementMm: round(Math.max(...drive.dense.map((r) => r.x.length())) * 1000),
      maxFitErrorMm: round(error * 1000),
    },
  };
}

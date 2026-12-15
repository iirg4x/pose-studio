import { MathUtils, Vector3 } from 'three';
import { mountStairs } from './actionProps';
import { blockBody, initializeBody, shoePose, type Staging } from './bodyAuthoring';
import { pressurePath } from './centroidal';
import { position, round, xyz } from './contactGeometry';
import { fitPath } from './gaitFit';
import { massTargets } from './massTargets';
import { sampleShoes, type Observation } from './motionObservations';
import { keyFeet } from './overgroundFeet';
import { physicalSettings, sides } from './physicalModel';
import { jointResponse } from './physics';
import type { Clip, PoseSampler } from './poseSampler';
import { smoothBodyTracks } from './spline';
import { signOf, stairPlan, type Climb, type StairOptions } from './stairPlan';
import { solveSupport } from './strideBalance';
import { smooth } from './worldTracks';

const ease = (t: number) => smooth(MathUtils.clamp(t, 0, 1));
function upperBody(plan: Climb, fps: number, poses: Staging[]) {
  const { lead, first, last, period } = plan;
  const gaze: number[] = [];
  for (const [f, row] of poses.entries()) {
    const move = (f - first.land) / period;
    const active =
      ease((f - first.lift + 0.45 * period) / (1.17 * period)) *
      (1 - ease((f - last.lift - 0.01 * period) / (1.14 * period)));
    const w = move * Math.PI;
    const drive = active * signOf(lead);
    const reach = drive * Math.cos(w - 0.11);
    const lean =
      ease((f - first.lift + 0.77 * period) / (1.49 * period)) *
      (1 - ease((f - last.lift + 0.23 * period) / (1.36 * period)));
    const flex = active * Math.cos(2 * w - 1.04);
    const step = drive * Math.sin(w - 0.28);
    row.hipYaw = -5.7 * reach;
    row.hipBank = -3.0 * step + 0.95 * reach;
    row.hipPitch = 2.3 + 6.7 * lean + 0.95 * flex;
    row.lean = 3.2 + lean * (9.4 + 24 * (plan.stairs.riseM - 0.135)) + flex * 2;
    row.yaw = 4.1 * drive * Math.cos(w - 0.36);
    row.bank = 1.77 * step - 0.65 * reach;
    row.vertebrae = Array.from({ length: 5 }, () => [0, 0, 0]);
    row.gaze = [0, -0.9 * row.yaw, -0.87 * row.bank];
    // Pick out the first riser before shifting, then look past the landing.
    gaze.push(
      3.3 +
        11.8 * ease((f / period - 0.05) / 0.66) -
        7.4 * ease((move - 0.03) / 1.2) -
        5.4 * ease((f - last.lift + 1.37 * period) / (1.59 * period)) +
        0.55 * flex,
    );
    row.grip = 0.19 + 0.052 * active;
    row.collarSwing = 0.16;
    row.spread = { l: 8.7, r: 8.7 };
    row.armPlane = { l: 5, r: 5 };
    row.wrist = { l: 0, r: 0 };
    for (const side of sides) {
      const amp = signOf(side) * drive * (side === lead ? 0.94 : 1);
      const forward = -amp * Math.cos(w - 0.43);
      row.swing[side] = -6.3 - 3.3 * active + 14.9 * forward;
      row.bend[side] = 16.5 + 12.2 * active - 7.9 * amp * Math.cos(w - 0.17);
      row.armPlane[side] += 9 * forward;
      row.spread[side] += 0.65 * active + 1.35 * forward;
      row.wrist[side] = -1.3 + 3.1 * amp * Math.cos(w - 0.69);
    }
  }
  // Independent lags through the five spinal regions, with gaze stabilized
  // above the rib cage instead of rotating a single rigid trunk.
  for (let axis = 0; axis < 3; axis++) {
    const target = poses.map(
      (q) => [q.lean - q.hipPitch!, q.yaw - q.hipYaw, q.bank - q.hipBank][axis],
    );
    for (const [j, w] of [0.14, 0.2, 0.25, 0.23, 0.18].entries()) {
      const drive = jointResponse(target, fps, 8.8 - 0.77 * j, 0.81);
      for (const [i, q] of poses.entries()) q.vertebrae![j][axis] = drive[i] * w;
    }
  }
  const eyes = jointResponse(gaze, fps, 5.9, 0.84);
  for (const [i, q] of poses.entries()) q.gaze![0] = (eyes[i] - q.lean) / 0.88;
}

export function climbStairs(sampler: PoseSampler, clip: Clip, options: StairOptions) {
  const p = clip.project;
  p.physicalModel = {
    trunk: 'regional',
    dynamicsStep: 'sample',
    soleProfile: 'contour',
    ...p.physicalModel,
  };
  const { cfg: base } = initializeBody(sampler, clip);
  if (base.soles || base.loads.length || base.payloads.length)
    throw Error('Climb with standard shoes and no carried loads or assigned forces.');
  const floor = base.floorY,
    s = Math.max(2, base.substeps),
    hz = s * p.fps;
  const plan = stairPlan(options, p.fps, p.end, floor);
  const { contacts, stairs, flights } = plan;
  mountStairs(p, stairs, floor);
  p.physicalModel = { ...p.physicalModel, staircase: stairs, contacts };
  const cfg = physicalSettings(sampler, clip, p.physicalModel);
  const shoes = sampleShoes(sampler, clip, cfg);
  const pressure = Array.from({ length: p.end * s + 1 }, (_, i) => plan.pressure(i / s));
  const path = (key: 'x' | 'z') =>
    pressurePath(
      pressure.map((v) => v[key]),
      pressure.map(() => 0.91),
      pressure.map(() => cfg.gravityMps2),
      hz,
    );
  const x = path('x'),
    z = path('z');
  const feet = pressure.map((_, i) => ({ l: plan.foot('l', i / s), r: plan.foot('r', i / s) }));
  const poses: Staging[] = Array.from({ length: p.end + 1 }, (_, f) => {
    const i = f * s,
      y = floor + plan.height(f);
    return {
      root: new Vector3(0, y, z[i]),
      pelvis: new Vector3(x[i], y + 0.949, z[i]),
      feet: feet[i],
      lean: 0,
      yaw: 0,
      bank: 0,
      hipYaw: 0,
      hipBank: 0,
      kneeOut: 0.034,
      swing: { l: 0, r: 0 },
      bend: { l: 0, r: 0 },
      grip: 0,
    };
  });
  upperBody(plan, p.fps, poses);
  const controls = blockBody(sampler, clip, shoes, poses);
  smoothBodyTracks(p, controls);
  keyFeet(sampler, clip, shoes, feet, s);
  const fit = massTargets(sampler, clip, cfg, s);
  const goals = pressure.map((_, i) => fit.origin.y - floor + plan.height(i / s));
  const samples = pressure.map((goal, i) => ({ goal, height: goals[i], x: x[i], z: z[i] }));

  // Compute reach from the solved hip landmarks and the *requested*
  // ankle marks. A clamped IK ankle would hide an overextended leg.
  const legs = sides.map((side) => {
    const at = (name: string) => position(sampler.rig.rest.get(name + '_' + side)!.world);
    const a = at('thigh').distanceTo(at('calf')),
      b = at('calf').distanceTo(at('foot'));
    // Reserve knee flexion through toe-off. Solving at full reach
    // makes a tiny change in hip height snap the free knee straight.
    const length2 = a * a + b * b + 2 * a * b * Math.cos(MathUtils.degToRad(16));
    const goals = feet.map((pair) => shoePose(sampler.rig, shoes, side, pair[side]).ankle);
    return { id: 'thigh_' + side, length2, goals };
  });
  function fitHeight(rows: Observation[]) {
    const limits = rows.map((r, i) => {
      let cap = Infinity;
      for (const leg of legs) {
        const hip = r.segments.find((q) => q.id === leg.id)!.origin!;
        const offset = hip.clone().sub(leg.goals[i]);
        const reach = Math.sqrt(Math.max(0, leg.length2 - offset.x ** 2 - offset.z ** 2));
        cap = Math.min(cap, r.com.y - floor + 0.844 * (reach - offset.y));
      }
      return cap;
    });
    return fitPath(goals, limits, hz, 0.071, undefined, 0.046);
  }
  const balance = solveSupport(
    fit,
    samples,
    cfg,
    p.fps,
    s,
    false,
    fitHeight,
    undefined,
    undefined,
    'rolling',
  );
  controls.push(stairs.prop);
  return {
    drive: 'stairs-v1',
    controls,
    stairs,
    contacts,
    clearanceM: plan.clearance,
    stepSeconds: round(plan.period / p.fps),
    ascentM: round(stairs.riseM * stairs.count),
    steps: flights.map((q) => ({
      side: q.side,
      tread: q.tread,
      lift: q.lift,
      land: q.land,
      to: xyz(q.target),
    })),
    ...balance,
  };
}

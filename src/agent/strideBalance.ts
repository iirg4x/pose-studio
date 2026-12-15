import { Vector3 } from 'three';
import { massTargets } from './massTargets';
import { editedReach } from './editedReach';
import { limbMode, sample } from '../core/model';
import { directTrack, smooth } from './worldTracks';
import { airForce, reaction } from './centroidal';
import { pressureMargin, round } from './contactGeometry';
import { distribute } from './contactForces';
import { supportMotion } from './drivenBalance';
import { periodicSupport } from './periodicSupport';
import { turnBalance } from './turnBalance';
import type { StrikeTargets } from './strikeBalance';
import { Observer, type Observation } from './motionObservations';
import { physicalSettings, type Settings, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import type { strideDrive } from './stepDrive';

/** Discrete angular momentum relative to the moving whole-body mass centre.
 * The first difference of these interval values is exactly the spin demand
 * of a centred second difference of link positions at the same spacing. */
export function momentum(a: Observation, b: Observation, hz: number) {
  const total = new Vector3();
  const cross = new Vector3();
  for (let k = 0; k < a.segments.length; k++) {
    const p = a.segments[k],
      q = b.segments[k];
    const u = p.center.clone().sub(a.com),
      v = q.center.clone().sub(b.com);
    total.addScaledVector(cross.crossVectors(u, v), p.kg * hz);
    total.addScaledVector(cross.crossVectors(p.radius, q.radius), p.kg * hz);
    if (p.section && q.section)
      for (let j = 0; j < 2; j++)
        total.addScaledVector(cross.crossVectors(p.section[j], q.section[j]), p.kg * hz);
  }
  return total;
}

/** Match the vertical spring trajectory, lateral and sagittal balance
 * equations together. Both horizontal components include air and spin
 * from the skinned rig. Reel the feet in only through the normal IK solve. */
export function followStride(
  sampler: PoseSampler,
  clip: Clip,
  cfg: Settings,
  drive: ReturnType<typeof strideDrive>,
  pressure: Vector3[],
  initialX: number[],
  initialZ: number[],
) {
  const p = clip.project,
    s = Math.max(2, cfg.substeps);
  const fit = massTargets(sampler, clip, cfg, s);
  const standing = fit.origin.y;
  const samples = drive.dense.map((r, i) => {
    const f = i / s,
      lo = Math.floor(f),
      hi = Math.ceil(f);
    return {
      goal: pressure[lo].clone().lerp(pressure[hi], f - lo),
      height: standing - cfg.floorY + r.y,
      x: initialX[lo] + (f - lo) * (initialX[hi] - initialX[lo]),
      z: initialZ[lo] + (f - lo) * (initialZ[hi] - initialZ[lo]),
    };
  });
  return solveSupport(fit, samples, cfg, p.fps, s, false);
}

export interface PressureSample {
  goal: Vector3;
  height: number;
  x: number;
  z: number;
}

// Frame rounding can put the weight transfer just after the actual sole
// has rolled onto a smaller patch. Constrain the *driving* pressure to that
// patch, then solve momentum again. At double support a large yaw moment
// can need a little more load on the arriving heel to produce a couple.
function fitTransfer(
  rows: Observation[],
  samples: PressureSample[],
  hz: number,
  cfg: Settings,
  checkShear: boolean,
  checkInterior = false,
) {
  for (let i = 1; i < rows.length - 1; i++) {
    const row = rows[i],
      { goal } = samples[i];
    const margin = pressureMargin(goal, row.support);
    if (!margin) continue;
    const outside = margin.margin < -1e-6;
    const single = !row.supportBySide.l.length || !row.supportBySide.r.length;
    if (!outside) {
      if (!checkShear || (!checkInterior && single && margin.margin > 0.008)) continue;
      const load = reaction(rows[i - 1], row, rows[i + 1], hz, cfg);
      if (load.yaw === null || !load.cop || load.cop.distanceTo(goal) > 0.002) continue;
      const wrench = { cop: load.cop, force: load.force, yaw: load.yaw };
      if (distribute(row.supportBySide, wrench, cfg.friction).status === 'solved') continue;
    }
    const center = row.support
      .reduce((sum, q) => sum.add(q), new Vector3())
      .divideScalar(row.support.length);
    // A heel taking the full load has little capacity for a turning
    // moment near its rim. Use both edges to form the resisting couple.
    goal.copy(margin.projected).lerp(center, outside ? 0.12 : single ? 0.66 : 0.27);
  }
}

// Fit pressure inside the measured contact hull as the foot rolls.
// A pressure target left behind at midsole until the first heel-up
// sample creates a step discontinuity. The adjacent samples can share
// that move while the whole sole is still in contact.
function rollPressure(
  rows: Observation[],
  samples: PressureSample[],
  hz: number,
  travel?: Vector3,
) {
  const n = samples.length - (travel ? 1 : 0);
  const data = rows.slice(0, n).map((r, i) => {
    const left = r.supportBySide.l.length > 0,
      right = r.supportBySide.r.length > 0;
    const center = r.support
      .reduce((p, x) => p.add(x), new Vector3())
      .divideScalar(r.support.length || 1);
    const shape = r.support.map((p) => p.clone().lerp(center, left && right ? 0 : 0.16));
    const goal = samples[i].goal;
    return { goal, initial: goal.clone(), shape, side: left && right ? 0 : left ? 1 : -1 };
  });
  const weight = (0.018 * hz) ** 2;
  for (let iter = 0; iter < 14; iter++) {
    for (let i = 0; i < n; i++) {
      const j = iter % 2 ? i : n - 1 - i;
      const { goal, shape, side, initial } = data[j];
      if (!side || !shape.length) continue;
      let total = 1;
      const mean = initial.clone();
      for (const k of [j - 1, j + 1]) {
        if (!travel && (k < 0 || k >= n)) continue;
        const other = data[(k + n) % n];
        if (other.side !== side) continue;
        mean.addScaledVector(other.goal, weight);
        if (travel && (k < 0 || k >= n)) mean.addScaledVector(travel, k < 0 ? -weight : weight);
        total += weight;
      }
      const inside = pressureMargin(mean.divideScalar(total), shape);
      if (inside) goal.copy(inside.projected);
    }
  }
  if (travel) samples[n].goal.copy(samples[0].goal).add(travel);
}

// A freely lifting arm carries its share of the body mass up and
// forward. Pinning total COM height unconditionally makes a standing
// character squat as the hand rises. Allow that contribution before
// solving the rest of the body against the contact forces.
function reachShift(
  observer: Observer,
  baseline: Observation[],
  samples: PressureSample[],
  side: Side,
  span: GestureWindow,
  hz: number,
  kg: number,
) {
  const ids = new Set(['upperarm_' + side, 'lowerarm_' + side, 'hand_' + side]);
  const moment = (row: Observation) =>
    row.segments.reduce(
      (v, q) =>
        ids.has(q.id) ? v.addScaledVector(q.center.clone().sub(row.pelvis), q.kg / kg) : v,
      new Vector3(),
    );
  const changes = baseline.map((row, i) => {
    if (row.frame <= span.from || row.frame >= span.to) return new Vector3();
    return moment(observer.read(baseline[i].frame, false)).sub(moment(row));
  });
  // Filter across a short time interval to keep key-tangent noise out
  // of the second derivative. Only bias pressure inside double support.
  const width = Math.ceil(0.095 * hz);
  const weights = Array.from(
    { length: 2 * width + 1 },
    (_, i) => 1 - Math.cos((Math.PI * i) / width),
  );
  const sum = weights.reduce((a, b) => a + b);
  let liftMm = 0,
    transferMm = 0;
  for (let i = 0; i < samples.length; i++) {
    const row = baseline[i];
    if (row.frame <= span.from || row.frame >= span.to) continue;
    const delta = new Vector3();
    for (let k = -width; k <= width; k++)
      if (changes[i + k]) delta.addScaledVector(changes[i + k], weights[k + width] / sum);
    const edge = smooth(Math.min(1, Math.min(row.frame - span.from, span.to - row.frame) * 0.5));
    const { goal } = samples[i];
    const lift = delta.y * 0.92 * edge;
    samples[i].height += lift;
    liftMm = Math.max(liftMm, Math.abs(lift) * 1000);
    if (!row.supportBySide.l.length || !row.supportBySide.r.length) continue;
    const margin = pressureMargin(goal, row.support)!.margin;
    const follow = smooth(Math.max(0, Math.min(1, (margin - 0.008) / 0.04)));
    const move = delta
      .setY(0)
      .multiplyScalar(1.85 * follow * edge)
      .clampLength(0, Math.max(0, margin - 0.007));
    goal.add(move);
    transferMm = Math.max(transferMm, move.length() * 1000);
  }
  return { liftMm: round(liftMm), transferMm: round(transferMm) };
}
interface GestureWindow {
  from: number;
  to: number;
}

/** Capture a grounded take's original pressure path and COM height BEFORE
 * editing the upper body. Refit the hips without changing the feet or
 * timing. A gesture can also yield in the spine within its own interval. */
export function supportForEdit(
  sampler: PoseSampler,
  clip: Clip,
  enabled?: boolean,
  gestureWindow?: GestureWindow,
) {
  if (enabled === undefined || enabled === false) return;
  if (enabled !== true) throw Error('preserveSupport must be boolean.');
  const p = clip.project,
    cfg = physicalSettings(sampler, clip, p.physicalModel ?? {});
  if (
    !cfg.contacts?.length ||
    cfg.groundVelocity.some((x) => x !== 0) ||
    cfg.loads.length ||
    cfg.door ||
    cfg.payloads.some((q) => !sampler.rig.bones.has(q.body)) ||
    p.motionRig ||
    p.loop?.enabled ||
    p.ikReference ||
    p.mirrorLinks ||
    p.referencePose
  )
    throw Error(
      'Use a grounded base clip with stationary supports, bone-mounted payloads only and no external forces.',
    );
  directTrack(p, 'hips', 0, p.end, false, cfg.substeps > 2 ? cfg.substeps : 1);
  const s = Math.max(2, cfg.substeps),
    observer = new Observer(sampler, clip, cfg);
  const rows = Array.from({ length: p.end * s + 1 }, (_, i) => {
    const f = i / s;
    const q = sample(p.tracks.root, f).q;
    if (
      Math.hypot(q[0], q[2]) > 1e-6 ||
      limbMode(p, 'leg_l', f) !== 'ik' ||
      limbMode(p, 'leg_r', f) !== 'ik' ||
      limbMode(p, 'arm_l', f) !== 'fk' ||
      limbMode(p, 'arm_r', f) !== 'fk'
    )
      throw Error('Support refitting uses upright roots, planted IK legs and FK arms.');
    return observer.read(f, false);
  });
  const samples = rows.map((r, i) => {
    const w = reaction(
      rows[Math.max(0, i - 1)],
      r,
      rows[Math.min(i + 1, rows.length - 1)],
      s * p.fps,
      cfg,
    );
    if (!r.support.length || !w.cop)
      throw Error('No loaded support at frame ' + i / s + '. Keep airborne motion separate.');
    return { goal: w.cop, height: r.com.y - cfg.floorY, x: r.com.x, z: r.com.z };
  });
  const original = cfg;
  const baseline = samples;
  return (edited?: Settings, reachSide?: Side) => {
    // A contact edit can add a prescribed reaction. The original pressure
    // targets still refer to the unedited performance. Reuse them on each
    // reach iteration without letting a previous fit move them.
    const cfg = edited ?? original;
    const samples = edited ? baseline.map((q) => ({ ...q, goal: q.goal.clone() })) : baseline;
    const shift =
      edited && reachSide && gestureWindow
        ? reachShift(
            new Observer(sampler, clip, cfg),
            rows,
            samples,
            reachSide,
            gestureWindow,
            p.fps * s,
            cfg.totalKg,
          )
        : undefined;
    const fit = massTargets(sampler, clip, cfg, s);
    // Hold the write until the solved rig can sustain the new load.
    const trial = solveSupport({ ...fit, commit: () => {} }, samples, cfg, p.fps, s, true);
    const reach = editedReach(rows, cfg.floorY, p.fps * s);
    const dropped = reach.exceeded(fit.rows);
    if (!dropped && !needsRelief(fit.rows, cfg, p.fps * s)) {
      fit.commit(true);
      return shift ? { ...trial, shift } : trial;
    }
    const revised = solveSupport(
      fit,
      samples,
      cfg,
      p.fps,
      s,
      true,
      reach.adjust,
      undefined,
      undefined,
      'edit',
      { gestureWindow },
    );
    return { ...revised, refit: dropped ? 'reach' : 'pressure', ...(shift ? { shift } : {}) };
  };
}

function needsRelief(rows: Observation[], cfg: Settings, hz: number) {
  return rows.some((r, i) => {
    if (!i || i === rows.length - 1 || !r.support.length) return false;
    const { cop, force, yaw } = reaction(rows[i - 1], r, rows[i + 1], hz, cfg);
    return (
      cop &&
      yaw !== null &&
      distribute(r.supportBySide, { cop, force, yaw }, cfg.friction).status !== 'solved'
    );
  });
}

export function solveSupport(
  fit: ReturnType<typeof massTargets>,
  samples: PressureSample[],
  cfg: Settings,
  fps: number,
  s: number,
  translationOnly: boolean,
  adaptHeight?: (rows: Observation[]) => number[],
  cycleTravel?: Vector3,
  strikes?: StrikeTargets,
  refitReach?: 'guided' | 'standing' | 'edit' | 'rolling',
  {
    gestureWindow,
    refineLanding,
    trunkFollow = 0,
  }: { gestureWindow?: GestureWindow; refineLanding?: () => number; trunkFollow?: number } = {},
) {
  const hz = fps * s,
    count = samples.length,
    m = cfg.totalKg;
  const { rows } = fit;
  function solve(i: number, precision: number) {
    const { x, height, z } = samples[i];
    fit.solve(i, new Vector3(x, height + cfg.floorY, z), precision);
  }
  const heights = samples.map((q) => q.height);
  let change = 0;
  let adjustment = 0;
  const counterturn = new Float64Array(count);
  const zero = new Vector3();
  const adaptPasses = adaptHeight ? (strikes ? 10 : 7) : 0;
  const initialTurn = adaptPasses + 3;
  // Guided loading moves the centre of pressure sooner. After the first
  // counterturn, give the actual bent legs another height fit and relieve
  // any remaining twist on the smaller heel and forefoot patches.
  const reachEnd = refitReach && strikes ? initialTurn + 4 : adaptPasses;
  const finalDrive = refitReach ? reachEnd + 4 : adaptPasses + (adaptHeight ? 3 : 1);
  // With a staggered stance and extra time on both feet, a quick
  // release can leave a twisting demand that the first forefoot
  // cannot sustain. Check the complete wrench before yielding again.
  const overloaded = () =>
    (refitReach === 'standing' || refitReach === 'edit' || refitReach === 'rolling') &&
    needsRelief(rows, cfg, hz);
  let heelCorrectionDeg: number | undefined;
  let exactLine = false;
  let pressureRetry = 0,
    yields = 0;
  function counterRotate(turns: Float64Array, precision: number) {
    adjustment = 0;
    for (let i = 0; i < count; i++) {
      counterturn[i] += turns[i];
      adjustment = Math.max(adjustment, Math.abs(counterturn[i]));
    }
    fit.turn(turns);
    for (let i = 0; i < count; i++) solve(i, precision);
  }
  for (let pass = 0; ; pass++) {
    const precision = exactLine && pass >= reachEnd ? 1e-13 : 1e-9;
    const settled = change < (exactLine ? 2e-13 : 2e-7);
    const last =
      pass > finalDrive &&
      (settled || pass >= Math.max(reachEnd, pressureRetry) + (exactLine ? 19 : 9));
    const tolerance = last ? precision : Math.max(precision, 2e-5 * 0.22 ** pass);
    for (let i = 0; i < count; i++) solve(i, tolerance);
    if (refineLanding && pass === reachEnd) {
      // Height has converged. Re-evaluate the links after adjusting
      // the incoming heel, ahead of the final pressure and turn passes.
      heelCorrectionDeg = refineLanding();
      for (let i = 0; i < count; i++) solve(i, 1e-10);
    }
    if (last) {
      if (!overloaded()) break;
      if (!pressureRetry) {
        // The axial response can shift the limiting sample along the
        // stance. Move its pressure away from the rim and solve again.
        fitTransfer(rows, samples, hz, cfg, true, true);
      } else {
        if ((!gestureWindow && refitReach !== 'rolling') || yields >= 3) break;
        const turns = turnBalance(rows, cfg, hz, cycleTravel, 'contact');
        if (gestureWindow)
          for (let i = 0; i < count; i++) {
            const { from, to } = gestureWindow;
            const margin = Math.min(i / s - from, to - i / s);
            turns[i] *= smooth(Math.max(0, Math.min(1, margin / (fps * 0.12))));
          }
        if (!turns.some((v) => Math.abs(v) > 1e-10)) break;
        counterRotate(turns, precision);
        yields++;
      }
      pressureRetry = pass;
    }
    if (refitReach && pass === 0) exactLine = rows.some((r) => r.support.length === 2);
    if (
      strikes &&
      (pass === initialTurn ||
        (refitReach && (pass === reachEnd || (pass === finalDrive && (exactLine || overloaded())))))
    ) {
      const mode =
        pass === initialTurn
          ? 'balance'
          : pass === finalDrive && !exactLine
            ? 'residual'
            : 'release';
      const turns = turnBalance(rows, cfg, hz, cycleTravel, mode);
      // Preserve the low-frequency thorax motion on the first pass.
      // All contact relief and final feasibility checks still run in full.
      if (mode === 'balance' && trunkFollow)
        for (let i = 0; i < count; i++) turns[i] *= 1 - 0.65 * trunkFollow;
      counterRotate(turns, precision);
    }
    if (refitReach && strikes && pass === 6) rollPressure(rows, samples, hz, cycleTravel);
    if (refitReach && pass === finalDrive - 1) fitTransfer(rows, samples, hz, cfg, true, true);
    if (adaptHeight && (pass === adaptPasses - 1 || pass === adaptPasses + 2))
      fitTransfer(rows, samples, hz, cfg, pass > adaptPasses);
    if (
      adaptHeight &&
      (pass < adaptPasses || (refitReach && pass >= initialTurn && pass < reachEnd))
    ) {
      const next = adaptHeight(rows);
      samples.forEach((v, i) => {
        heights[i] = v.height = next[i];
      });
      // Re-evaluate link momentum on the next outer pass together
      // with the horizontal change. Refine with fixed height at the end.
    }
    // The first loaded heel can consist of only two sole vertices.
    // Reproject after each IK solve on that moving line. Even a tiny
    // normal offset admits no exact vertical force distribution.
    if (refitReach)
      for (let i = 0; i < count; i++) {
        if (rows[i].support.length !== 2) continue;
        const { goal } = samples[i];
        goal.copy(pressureMargin(goal, rows[i].support)!.projected);
      }
    const H = rows.slice(1).map((r, i) => momentum(rows[i], r, hz));
    // Heights remain absolute for acceleration. Gravity and lateral shear
    // act through a shorter arm as the supporting tread rises.
    const leverage = cfg.staircase
      ? samples.map(({ height, goal }) => height + cfg.floorY - goal.y)
      : heights;
    const contact = samples.map(({ height, goal }, i) => {
      const seam = cycleTravel && (i === 0 || i === count - 1);
      const a = seam ? count - 2 : Math.max(i - 1, 0),
        c = seam ? 1 : Math.min(i + 1, count - 1);
      const v = rows[c].com.clone().sub(rows[a].com);
      if (seam) v.add(cycleTravel);
      v.multiplyScalar(hz / 2);
      const applied = airForce(v, cfg.air, i / s);
      const row = rows[i];
      for (const load of row.loads) applied.add(load.force);
      const normal =
        m * (cfg.gravityMps2 + (heights[a] - 2 * height + heights[c]) * hz ** 2) - applied.y;
      if (normal <= 0) throw Error('Loss of support at frame ' + i / s + '. Reduce the step rate.');
      const rate = (H[i] ?? (cycleTravel ? H[0] : zero))
        .clone()
        .sub(H[i - 1] ?? (cycleTravel ? H[H.length - 1] : zero))
        .multiplyScalar(hz);
      // dH/dt about the COM consists of the floor moment plus any
      // off-centre forces and applied couples. Remove the latter before
      // inverting the pressure equations. Air acts at the mass centre.
      for (const load of row.loads)
        rate.sub(load.point.clone().sub(row.com).cross(load.force)).sub(load.torque);
      return {
        normal,
        x: goal.x * normal - rate.z - leverage[i] * applied.x,
        z: goal.z * normal + rate.x - leverage[i] * applied.z,
      };
    });
    const normal = contact.map((q) => q.normal);
    if (strikes && (pass === 1 || pass === 3 || pass === 5)) {
      const previous = samples.map((q) => q.goal.clone());
      strikes(rows, samples, normal, heights, m, hz);
      for (let i = 0; i < count; i++) {
        const delta = samples[i].goal.clone().sub(previous[i]);
        contact[i].x += normal[i] * delta.x;
        contact[i].z += normal[i] * delta.z;
      }
    }
    const axis = (key: 'x' | 'z') => {
      const rhs = contact.map((q) => q[key]);
      return cycleTravel
        ? periodicSupport(leverage, normal, rhs, m, hz, cycleTravel[key])
        : supportMotion(leverage, normal, rhs, m, hz);
    };
    const x = axis('x'),
      z = axis('z');
    change = 0;
    for (let i = 0; i < count; i++) {
      const v = samples[i];
      change = Math.max(change, Math.hypot(x[i] - v.x, z[i] - v.z));
      v.x = x[i];
      v.z = z[i];
    }
  }
  fit.commit(translationOnly);
  return {
    ...(gestureWindow && yields ? { turnControls: fit.turnControls } : {}),
    ...(heelCorrectionDeg === undefined ? {} : { heelCorrectionDeg }),
    ...(strikes || yields ? { peakCounterturnDeg: round((adjustment * 180) / Math.PI) } : {}),
    balanceChangeMm: round(change * 1000),
    maxHeightErrorMm: round(
      Math.max(...rows.map((r, i) => Math.abs(r.com.y - cfg.floorY - samples[i].height))) * 1000,
    ),
  };
}

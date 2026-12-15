import { MathUtils, Quaternion, Vector3 } from 'three';
import { reaction } from './centroidal';
import { padProps } from './pressPad';
import { pressSummary, fingerFrames } from './springReaction';
import { doorProps } from './doorAsset';
import { doorIds } from './doorMotion';
import { doorSummary, type DoorSample } from './doorContact';
import { stairAudit } from './stairAudit';
import { checkedFixture, stairAsset } from './actionProps';
import { checkBeam } from './sceneProps';
import { horizontal, pressureMargin, round, xyz } from './contactGeometry';
import { Observer, type Observation } from './motionObservations';
import { auditPassages, type SoleFrame } from './shoePassages';
import { physicalSettings, sides, type PhysicalModel, type Settings } from './physicalModel';
import { clipFrames, type Clip, type PoseSampler } from './poseSampler';
import { driver, jointName } from './physics';
import { distribute } from './contactForces';
import { limbLoads } from './jointLoads';
import { floorTwist } from './floorTwist';
import { inspectSpine } from './spine';
import { standingLoads, supportTransfers, type SupportSample } from './supportTransfers';

const remedies = {
  floorPenetration: 'Lift the contacting patch or retime the swing.',
  contactGap: 'Plant the marked point and check the reach of both legs.',
  footSlide: 'Lock the material point in floor space. Use heel or toe spans for a roll.',
  handSlip: 'Refit the hand to the contact point and check the fingers and the referenced prop.',
  doorPlacement:
    'Restore the hinge, lever and panel tracks or re-solve the opening with the changed dimensions.',
  doorGrip: 'Oppose the thumb to at least two curled fingers over the lever until release.',
  leverPenetration:
    'Approach over the lever and unwind the fingers as the push ends. Check the wrist path on withdrawal.',
  buttonPlacement:
    'Keep the panel fixed and slide its cap along the spring axis only during contact.',
  buttonPenetration: 'Pull the fingertip back from the button face or match the cap motion.',
  openGrip:
    'Curl the carrying fingers under the handle and check their return around the far side.',
  loadAttachment:
    'Restore the grip attachment or update the box offset and orientation to match the visible prop.',
  selfIntersection: 'Move the limb or change its pole around the overlapping segment.',
  obstacle: 'Route the indicated segment around the obstacle, including the approach.',
  obstaclePlacement:
    'Keep the prop aligned with the stationary box or update both the placement and box geometry.',
  obstacleClearance: 'Raise the swinging shoe over the edge or move the takeoff and landing marks.',
  support: 'Transfer weight earlier or move the support and recompute the pressure path.',
  friction: 'Reduce horizontal acceleration or extend the braking time.',
  tensileFloor: 'The floor cannot pull. Lower upward acceleration changes or release support.',
  impact: 'Lengthen the loading phase and absorb the landing through the hips.',
  flight: 'Fit a ballistic mass path or supply the missing support or external load.',
  flightSpin:
    'Conserve whole-body angular momentum in flight. Counter-rotate the torso as limbs move.',
  sampleCoverage: 'Extend the clip or increase sampling so acceleration can be measured.',
  unmeasuredFlight: 'Add enough time samples to measure acceleration during flight.',
  yawMoment: 'Reduce rotation demand or increase the effective contact area.',
  contactWrench:
    'Shear and twist cannot be produced together on these patches. Redistribute pressure or retime the turn.',
  jointMoment: 'Bring the load closer, redistribute support or allow more time to accelerate.',
  effortCoverage: 'Resolve the foot forces and assign carried mass to the limb that supports it.',
  loopPosition: 'Match the endpoints in a frame translated by the root travel.',
  loopRotation: 'Match the orientation on both ends of the loop.',
  loopVelocity: 'Match the incoming and outgoing slopes at the loop seam.',
} as const;
type Rule = keyof typeof remedies;
export interface PhysicalFailure {
  kind: 'physical';
  id: string;
  rule: Rule;
  bone: string;
  joint: string;
  side: 'left' | 'right' | 'center';
  control: string | null;
  other?: string;
  frame: number;
  from: number;
  to: number;
  measured: number;
  unit: string;
  limit: number;
  excess: number;
  comparison?: 'minimum';
  remedy: string;
  measuredDeg?: never;
  excessDeg?: never;
}
function issues(step: number, p: Clip['project']) {
  const failures: PhysicalFailure[] = [];
  const last = new Map<string, PhysicalFailure>();
  function flag(
    rule: Rule,
    frame: number,
    bone: string,
    measured: number,
    limit: number,
    unit: string,
    other?: string,
  ) {
    if (!Number.isFinite(measured) || !Number.isFinite(limit))
      throw Error('Nonfinite ' + rule + ' on ' + bone + ' at ' + frame);
    const minimum = rule === 'obstacleClearance';
    const excess = minimum ? limit - measured : measured - limit;
    if (excess <= 1e-5) return;
    const id = rule + ':' + bone + (other ? ':' + other : '');
    const data = {
      frame: round(frame),
      measured: round(measured),
      limit: round(limit),
      excess: round(excess),
      ...(minimum ? { comparison: 'minimum' as const } : {}),
      control:
        rule === 'doorGrip' || rule === 'leverPenetration'
          ? 'hand_' + bone.at(-1)
          : (rule === 'handSlip' || rule === 'buttonPenetration') &&
              /^(thumb|index|middle|ring|pinky)_0[123]_[lr]$/.test(bone)
            ? 'hand_' + bone.at(-1)
            : rule === 'openGrip' || bone.startsWith('prop:')
              ? bone
              : rule === 'loadAttachment' && other
                ? other
                : driver(p, frame, bone).control,
    };
    const previous = last.get(id);
    if (previous && frame - previous.to <= step + 1e-5) {
      previous.to = round(frame);
      // Use the first sample of a flat peak. Comparing raw to rounded values
      // can otherwise move the reported error to an arbitrary later frame.
      if (minimum ? data.measured < previous.measured : data.measured > previous.measured)
        Object.assign(previous, data);
      return;
    }
    const issue: PhysicalFailure = {
      kind: 'physical',
      id,
      rule,
      bone,
      other,
      joint: jointName(bone),
      side: bone.endsWith('_l') ? 'left' : bone.endsWith('_r') ? 'right' : 'center',
      ...data,
      from: data.frame,
      to: data.frame,
      unit,
      remedy: remedies[rule],
    };
    failures.push(issue);
    last.set(id, issue);
  }
  return { failures, flag };
}
type Flag = ReturnType<typeof issues>['flag'];

function checkGeometry(row: Observation, cfg: Settings, flag: Flag) {
  const t = cfg.tolerances,
    f = row.frame;
  if (row.door) {
    const q = row.door;
    for (const [id, value] of [
      [doorIds.jamb, q.jambErrorMm],
      [doorIds.panel, q.leafErrorMm],
      [doorIds.handle, q.handleErrorMm],
    ] as const)
      flag('doorPlacement', f, id, value, Math.min(t.driftMm, 1), 'mm', q.hand);
    if (q.gripGapMm !== undefined) {
      flag('doorGrip', f, q.hand, q.gripGapMm, Math.min(t.gapMm, 4), 'mm', doorIds.handle);
      flag('handSlip', f, q.hand, q.errorMm!, Math.min(t.driftMm, 2), 'mm', doorIds.handle);
    }
    flag(
      'leverPenetration',
      f,
      q.nearestBone,
      q.skinPenetrationMm,
      Math.min(t.penetrationMm, 1),
      'mm',
      doorIds.handle,
    );
    if (q.finger)
      flag('obstacle', f, q.finger, q.penetrationMm!, t.penetrationMm, 'mm', 'obstacle:door');
  }
  for (const q of row.presses ?? []) {
    flag('buttonPlacement', f, q.cap, q.capErrorMm, Math.min(t.driftMm, 1), 'mm', q.body);
    flag('buttonPlacement', f, q.post, q.postErrorMm, Math.min(t.driftMm, 1), 'mm', q.body);
    flag(
      'buttonPenetration',
      f,
      q.body,
      q.penetrationMm,
      Math.min(t.penetrationMm, 1),
      'mm',
      q.cap,
    );
  }
  for (const prop of row.obstacleProps ?? [])
    flag(
      'obstaclePlacement',
      f,
      prop.id,
      prop.errorMm,
      t.driftMm,
      'mm',
      'obstacle:' + prop.obstacle,
    );
  for (const box of row.boxes ?? []) {
    if (box.prop)
      flag('loadAttachment', f, box.body, box.mismatch * 1000, t.driftMm, 'mm', box.prop);
    if (box.grip !== undefined)
      flag('openGrip', f, box.body, box.grip * 1000, t.gapMm, 'mm', box.prop);
  }
  for (const s of sides)
    flag('floorPenetration', f, 'foot_' + s, -row.clearances[s], t.penetrationMm, 'mm');
  for (const w of row.witnesses) {
    // The door compares against the placed visual lever above, including
    // any prop offset. Do not report the same slip twice.
    if (row.door?.errorMm !== undefined && w.effector === row.door.hand) continue;
    flag(
      w.effector.startsWith('foot') ? 'footSlide' : 'handSlip',
      f,
      w.marker ?? w.effector,
      w.driftMm,
      t.driftMm,
      'mm',
    );
    flag('contactGap', f, w.effector, w.gapMm, t.gapMm, 'mm');
  }
  for (const hit of row.intersections) {
    const floor = hit.other === 'floor';
    flag(
      floor
        ? 'floorPenetration'
        : hit.other.startsWith('obstacle:')
          ? 'obstacle'
          : 'selfIntersection',
      f,
      hit.bone,
      hit.depthMm,
      floor ? t.penetrationMm : t.overlapMm,
      'mm',
      hit.other,
    );
  }
}

/** Use one display-frame central differences. The observer independently inspects
 * subframes and irregular authored keys for contacts, intersections and anatomy. */
export function demand(
  rows: Observation[],
  i: number,
  fps: number,
  cfg: Settings,
  periodic = false,
  stride = 1,
) {
  const n = rows.length - 1;
  if (!periodic && (i < stride || i + stride > n)) return null;
  // The repeated endpoint has its own world-space footprint. Wrap the
  // neighbor across the seam and retain the translated centre of pressure.
  const step = i;
  const travel = rows[n].root.clone().sub(rows[0].root);
  const a = step - stride,
    c = step + stride;
  const before = rows[a < 0 ? a + n : a],
    after = rows[c > n ? c - n : c];
  const row = rows[step];
  const wrench = reaction(
    before,
    row,
    after,
    fps / stride,
    cfg,
    a < 0 ? travel.clone().negate() : undefined,
    c > n ? travel : undefined,
  );
  const pressure = wrench.cop && pressureMargin(wrench.cop, row.support);
  return { ...wrench, pressure };
}

function loopPose(sampler: PoseSampler) {
  return new Map(
    [...sampler.rig.bones].map(([name, b]) => [
      name,
      {
        p: b.getWorldPosition(new Vector3()),
        q: b.getWorldQuaternion(new Quaternion()),
      },
    ]),
  );
}
function checkLoop(
  poses: Map<number, ReturnType<typeof loopPose>>,
  clip: Clip,
  cfg: Settings,
  flag: Flag,
) {
  const { end, fps } = clip.project;
  const n = end * cfg.substeps;
  const a = poses.get(0)!,
    b = poses.get(n)!,
    first = poses.get(1)!,
    last = poses.get(n - 1)!;
  const dt = 1 / cfg.substeps;
  const walk = b.get('root')!.p.clone().sub(a.get('root')!.p);
  for (const [id, start] of a) {
    const finish = b.get(id)!;
    const startV = first.get(id)!.p.clone().sub(start.p);
    const endV = finish.p.clone().sub(last.get(id)!.p);
    flag(
      'loopPosition',
      end,
      id,
      finish.p.clone().sub(walk).distanceTo(start.p) * 1000,
      cfg.tolerances.seamMm,
      'mm',
    );
    flag(
      'loopRotation',
      end,
      id,
      (start.q.angleTo(finish.q) * 180) / Math.PI,
      cfg.tolerances.seamDeg,
      'deg',
    );
    flag(
      'loopVelocity',
      end,
      id,
      (startV.distanceTo(endV) * fps) / dt,
      cfg.tolerances.seamMps,
      'm/s',
    );
  }
  return xyz(walk);
}

function observationTrace(
  row: Observation,
  w: ReturnType<typeof demand>,
  distribution: ReturnType<typeof distribute> | null,
  jointLoads: ReturnType<ReturnType<typeof limbLoads>>,
  spine: ReturnType<typeof inspectSpine>,
  floor: number,
  wrenchPoint?: Vector3,
) {
  return {
    frame: round(row.frame),
    spine,
    com: xyz(row.com),
    pelvis: xyz(row.pelvis),
    ...(row.boxes
      ? {
          boxes: row.boxes.map((box) => ({
            body: box.body,
            prop: box.prop,
            center: xyz(box.center),
            rotation: box.rotation.toArray().map((x) => round(x)),
            floorClearanceMm: round((box.bottom - floor) * 1000),
            attachmentErrorMm: round(box.mismatch * 1000),
            ...(box.grip === undefined ? {} : { gripGapMm: round(box.grip * 1000) }),
          })),
        }
      : {}),
    ...(row.presses ? { presses: row.presses } : {}),
    ...(row.door ? { door: row.door } : {}),
    ...(row.obstacleProps
      ? { obstacleProps: row.obstacleProps.map((p) => ({ ...p, errorMm: round(p.errorMm) })) }
      : {}),
    ...(row.crossings
      ? {
          crossings: row.crossings.map(({ side, obstacle, point, clearanceMm, minimumMm }) => ({
            side,
            obstacle,
            point: xyz(point),
            clearanceMm: round(clearanceMm),
            minimumMm: round(minimumMm),
          })),
        }
      : {}),
    soleClearanceMm: { l: round(row.clearances.l), r: round(row.clearances.r) },
    contacts: row.witnesses.map((c) => ({
      effector: c.effector,
      ...(c.marker ? { marker: c.marker } : {}),
      patch: c.patch,
      from: round(c.start),
      inferred: c.auto,
      point: xyz(c.point),
      target: xyz(c.target),
      driftMm: round(c.driftMm),
      gapMm: round(c.gapMm),
    })),
    support: row.support.map(xyz),
    loads: row.loads.map((l) => ({
      body: l.body,
      point: xyz(l.point),
      forceN: xyz(l.force),
      torqueNm: xyz(l.torque),
    })),
    intersections: row.intersections.map((i) => ({ ...i, depthMm: round(i.depthMm) })),
    dynamics: w
      ? {
          accelerationMps2: xyz(w.acceleration),
          velocityMps: xyz(w.velocity),
          windMps: xyz(w.wind),
          dragN: xyz(w.drag),
          dragPowerW: round(w.dragPowerW),
          angularMomentumNms: xyz(w.angularMomentum),
          kineticJ: round(w.kineticJ),
          potentialJ: round(w.potentialJ),
          requiredFloorN: xyz(w.force),
          requiredMomentNm: xyz(w.moment),
          distribution,
          jointLoads,
          bodyWeights: round(w.normal),
          cop: row.support.length && w.cop ? xyz(w.cop) : null,
          ...(wrenchPoint ? { wrenchPlanePoint: xyz(wrenchPoint) } : {}),
          marginMm: w.pressure ? round(w.pressure.margin * 1000) : null,
          friction: row.support.length && w.friction !== null ? round(w.friction) : null,
          freeMomentNm: row.support.length && w.yaw !== null ? round(w.yaw) : null,
          flightMps2: row.support.length ? null : round(w.flightResidual),
          freeAngularResidualNm: row.support.length ? null : xyz(w.angularResidual),
        }
      : null,
  };
}

export function motionAudit(
  sampler: PoseSampler,
  clip: Clip,
  model: PhysicalModel,
  trace = false,
  inspectSolved?: (frame: number) => void,
) {
  const p = clip.project;
  if (p.editing !== 'body') throw Error('Ground dynamics need the full body in an inertial frame.');
  const cfg = physicalSettings(sampler, clip, model),
    t = cfg.tolerances;
  for (const o of cfg.obstacles) if ('min' in o && o.prop) checkBeam(p, o);
  for (const load of cfg.loads) if (load.spring) padProps(p, load.spring, cfg.floorY);
  if (cfg.staircase) checkedFixture(p, stairAsset(cfg.staircase));
  if (cfg.door) doorProps(p, cfg.door);
  const doorHistory: DoorSample[] = [];
  const observer = new Observer(sampler, clip, cfg);
  const periodic = !!p.loop?.enabled && !p.loop.start && p.loop.end === p.end && p.end >= 2;
  const { failures, flag } = issues(1 / cfg.substeps, p);
  const regular = new Set(
    Array.from({ length: p.end * cfg.substeps + 1 }, (_, i) => i / cfg.substeps),
  );
  const frameSet = new Set([...regular, ...clipFrames(clip)]);
  const initialCount = frameSet.size;
  for (const f of fingerFrames(p, cfg.contacts, cfg.substeps)) frameSet.add(f);
  const times = [...frameSet].sort((a, b) => a - b);
  const pressHistory: Pick<Observation, 'presses' | 'frame'>[] = [];
  const rows: Observation[] = [];
  const seam = new Map<number, ReturnType<typeof loopPose>>();
  const spine: ReturnType<typeof inspectSpine>[] = [];
  let worstDrift = 0,
    worstGap = 0,
    worstDepth = 0,
    worstOverlap = 0;
  const boxes: {
    body: string;
    massKg: number;
    prop?: string;
    minClearanceMm: number;
    lowestFrame: number;
    maxAttachmentErrorMm: number;
    maxGripGapMm?: number;
  }[] = [];
  const soleTimeline: SoleFrame[] = [];
  const spans = new Map<
    string,
    {
      effector: string;
      marker?: string;
      patch?: string;
      from: number;
      to: number;
      inferred: boolean;
    }
  >();
  for (const f of times) {
    const row = observer.read(f);
    inspectSolved?.(f);
    if (regular.has(f)) {
      // Capture the two endpoint poses and their adjacent samples
      // from this pass, including the shared middle of a two-frame loop.
      const index = rows.length,
        n = p.end * cfg.substeps;
      if (periodic && (index <= 1 || index >= n - 1)) seam.set(index, loopPose(sampler));
      rows.push(row);
      if (trace) spine.push(inspectSpine(sampler.rig));
    }
    checkGeometry(row, cfg, flag);
    if (row.door) doorHistory.push(row.door);
    if (row.presses) pressHistory.push({ frame: f, presses: row.presses });
    if (row.footprints)
      soleTimeline.push({ frame: f, footprints: row.footprints, crossings: row.crossings });
    for (const [index, box] of (row.boxes ?? []).entries()) {
      const info = (boxes[index] ??= {
        body: box.body,
        massKg: box.massKg,
        prop: box.prop,
        minClearanceMm: Infinity,
        lowestFrame: 0,
        maxAttachmentErrorMm: 0,
      });
      const y = round((box.bottom - cfg.floorY) * 1000);
      if (y < info.minClearanceMm) {
        info.minClearanceMm = y;
        info.lowestFrame = round(f);
      }
      info.maxAttachmentErrorMm = Math.max(info.maxAttachmentErrorMm, round(box.mismatch * 1000));
      if (box.grip !== undefined)
        info.maxGripGapMm = Math.max(info.maxGripGapMm ?? 0, round(box.grip * 1000));
    }
    for (const c of row.witnesses) {
      worstDrift = Math.max(worstDrift, c.driftMm);
      worstGap = Math.max(worstGap, c.gapMm);
      const key = c.effector + ':' + c.start;
      spans.set(key, {
        effector: c.effector,
        ...(c.marker ? { marker: c.marker } : {}),
        patch: c.patch,
        from: round(c.start),
        to: round(f),
        inferred: c.auto,
      });
    }
    worstDepth = Math.max(worstDepth, -row.clearances.l, -row.clearances.r);
    for (const hit of row.intersections) {
      if (hit.other === 'floor') worstDepth = Math.max(worstDepth, hit.depthMm);
      else worstOverlap = Math.max(worstOverlap, hit.depthMm);
    }
  }
  const { crossings, additionalSoleSamples, overlapMm } = auditPassages(
    sampler,
    clip,
    observer.shoes,
    cfg,
    soleTimeline,
    (at, q) =>
      flag(
        'obstacleClearance',
        at,
        'foot_' + q.side,
        q.clearanceMm,
        q.minimumMm,
        'mm',
        'obstacle:' + q.obstacle,
      ),
  );
  worstOverlap = Math.max(worstOverlap, overlapMm);
  const loopTravel = periodic ? checkLoop(seam, clip, cfg, flag) : undefined;
  const samples: ReturnType<typeof observationTrace>[] = [];
  let supportSamples = 0,
    flightSamples = 0,
    dynamicSamples = 0;
  const distributionCounts = { solved: 0, infeasible: 0, unresolved: 0 };
  let compressiveSamples = 0;
  const gaps: {
    frame: number;
    reason: 'infeasible' | 'unresolved' | 'noPressure' | 'loadPath';
    support: string[];
  }[] = [];
  const loadsAt = limbLoads(sampler);
  const twist = floorTwist();
  const supportHistory: SupportSample[] = [];
  const peakMomentNm: Record<string, { frame: number; value: number }> = {};
  let effortSamples = 0;
  let peakNormal: number | null = null,
    peakFriction: number | null = null,
    worstOutside: number | null = null,
    worstFlight: number | null = null,
    worstTorque: number | null = null;
  let flightStart: number | undefined,
    measuredFlight = false;
  const finishFlight = () => {
    if (flightStart !== undefined && !measuredFlight)
      flag('unmeasuredFlight', flightStart, 'pelvis', 1, 0, 'interval');
    flightStart = undefined;
    measuredFlight = false;
  };
  // Never infer a nonzero support from the COM alone. Check the measured support polygon.
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i],
      f = row.frame;
    const n = rows.length - 1;
    const window = cfg.dynamicsStep === 'sample' ? 1 : cfg.substeps;
    const stride = periodic ? window : Math.min(i, n - i, window);
    let w = stride ? demand(rows, i, p.fps * cfg.substeps, cfg, periodic, stride) : null;
    if (row.support.length) {
      finishFlight();
      // Resolve the last support force and the onset of impact at native
      // sample spacing. A broad stencil mixes free motion into toe pressure.
      if (w && !periodic && stride > 1) {
        let half = stride;
        while (half > 1 && (!rows[i - half].support.length || !rows[i + half].support.length))
          half--;
        if (half !== stride) w = demand(rows, i, p.fps * cfg.substeps, cfg, false, half);
      }
    } else {
      flightStart ??= f;
      // Do not smear launch and landing forces across free flight.
      if (w && !periodic) {
        let half = stride;
        while (half > 1 && (rows[i - half + 1].support.length || rows[i + half - 1].support.length))
          half--;
        if (half !== stride) w = demand(rows, i, p.fps * cfg.substeps, cfg, false, half);
      }
    }
    const distribution =
      w?.cop && row.support.length && w.yaw !== null
        ? distribute(
            row.supportBySide,
            { cop: w.cop, force: w.force, yaw: w.yaw },
            cfg.friction,
            t.supportMm / 1000,
            cfg.soleProfile === 'contour' &&
              row.supportBySide.l.length &&
              row.supportBySide.r.length
              ? row.com.y - (row.supportY ?? cfg.floorY)
              : undefined,
            MathUtils.smoothstep(
              Math.hypot(
                w.velocity.x - cfg.groundVelocity[0],
                w.velocity.z - cfg.groundVelocity[2],
              ),
              0.25,
              0.65,
            ),
          )
        : null;
    if (distribution) distributionCounts[distribution.status]++;
    // A plane-reduced wrench on two levels can project outside the
    // horizontal hull. Only the resolved normal-force centre is a COP.
    let wrenchPoint: Vector3 | undefined;
    if (cfg.staircase && w?.cop && w.yaw !== null && distribution?.status === 'solved') {
      const center = new Vector3();
      let forceY = 0;
      for (const q of distribution.feet) {
        center.addScaledVector(new Vector3(...q.cop), q.forceN[1]);
        forceY += q.forceN[1];
      }
      center.divideScalar(forceY);
      wrenchPoint = w.cop;
      w.yaw -= center.clone().sub(wrenchPoint).cross(w.force).y;
      w.cop = center;
      w.pressure = pressureMargin(center, row.support);
    }
    if (distribution?.shearModel === 'compressive') compressiveSamples++;
    if (cfg.contacts) {
      const { l, r } = row.supportBySide;
      const load =
        w && distribution?.status === 'solved' ? { l: 0, r: 0, bodyWeights: w.normal } : null;
      if (load && distribution)
        for (const foot of distribution.feet) load[foot.side] = foot.fraction;
      supportHistory.push({
        support: l.length ? (r.length ? 'both' : 'l') : r.length ? 'r' : 'none',
        load,
      });
    }
    const jointLoads =
      w && (!row.support.length || distribution) ? loadsAt(row, w.parts, distribution) : null;
    if (w && !jointLoads)
      gaps.push({
        frame: round(f),
        reason:
          distribution && distribution.status !== 'solved'
            ? distribution.status
            : row.support.length && !distribution
              ? 'noPressure'
              : 'loadPath',
        support: [...new Set(row.witnesses.map((q) => q.effector))],
      });
    if (jointLoads) {
      effortSamples++;
      for (const [id, m] of Object.entries(jointLoads)) {
        if (!peakMomentNm[id] || peakMomentNm[id].value < m.magnitudeNm)
          peakMomentNm[id] = { frame: round(f), value: m.magnitudeNm };
        if (Object.hasOwn(cfg.maxMomentNm, id))
          flag('jointMoment', f, id, m.magnitudeNm, cfg.maxMomentNm[id], 'Nm');
      }
    } else if (w)
      for (const id of Object.keys(cfg.maxMomentNm)) flag('effortCoverage', f, id, 1, 0, 'sample');
    if (trace)
      samples.push(
        observationTrace(row, w, distribution, jointLoads, spine[i], cfg.floorY, wrenchPoint),
      );
    if (!w) continue;
    dynamicSamples++;
    if (!row.support.length) {
      measuredFlight = true;
      flightSamples++;
      flag('flight', f, 'pelvis', w.flightResidual, t.flightMps2, 'm/s²');
      flag(
        'flightSpin',
        f,
        'pelvis',
        w.angularResidual.length() / cfg.totalKg,
        t.flightTorqueNmPerKg,
        'Nm/kg',
      );
      worstFlight = Math.max(worstFlight ?? 0, w.flightResidual);
      worstTorque = Math.max(worstTorque ?? 0, w.angularResidual.length());
      continue;
    }
    supportSamples++;
    twist.observe(row, w);
    peakNormal = Math.max(peakNormal ?? -Infinity, w.normal);
    flag('tensileFloor', f, 'pelvis', -w.normal, 0.02, 'body weights');
    flag('impact', f, 'pelvis', w.normal, t.peakBodyWeights, 'body weights');
    // At liftoff a very light normal force may make the ratio singular. The force
    // inequality still applies even if a pressure point cannot be estimated.
    const horizontalDemand = horizontal(w.force).length();
    const envelope = Math.max(0, w.force.y) * cfg.friction;
    if (w.friction !== null) {
      peakFriction = Math.max(peakFriction ?? 0, w.friction);
      flag('friction', f, 'pelvis', w.friction, cfg.friction, 'ratio');
    } else flag('friction', f, 'pelvis', horizontalDemand, envelope, 'N');
    if (w.pressure && w.cop && w.yaw !== null) {
      const outside = Math.max(0, -w.pressure.margin * 1000);
      worstOutside = Math.max(worstOutside ?? 0, outside);
      flag('support', f, 'pelvis', outside, t.supportMm, 'mm');
      const arm = Math.max(...row.support.map((p) => p.distanceTo(w.cop!)));
      flag('yawMoment', f, 'pelvis', Math.abs(w.yaw), arm * envelope, 'Nm');
      if (
        distribution?.status === 'infeasible' &&
        outside <= t.supportMm &&
        horizontalDemand <= envelope + 1e-5 &&
        Math.abs(w.yaw) <= arm * envelope + 1e-5
      )
        flag('contactWrench', f, 'pelvis', distribution.separation, 0, 'normalized gap');
    }
  }
  finishFlight();
  if (!dynamicSamples) flag('sampleCoverage', 0, 'pelvis', 1, 0, 'interval');
  const presses = pressSummary(cfg.loads, pressHistory);
  const numeric = (value: number | null) => (value === null ? null : round(value));
  const standing =
    cfg.contacts && !periodic ? standingLoads(supportHistory, p.fps, cfg.substeps) : undefined;
  return {
    ok: failures.length === 0,
    model: cfg.trunk === 'regional' ? 'regional-y-up-v2' : 'segmented-y-up-v1',
    air: cfg.air,
    massKg: cfg.massKg,
    totalKg: cfg.totalKg,
    ...(boxes.length ? { boxes } : {}),
    ...(cfg.door ? { door: doorSummary(p, cfg.door, doorHistory) } : {}),
    ...(cfg.staircase ? { staircase: stairAudit(cfg, rows, crossings, supportHistory) } : {}),
    ...(presses.length ? { presses } : {}),
    ...(cfg.obstacles.some((b) => 'min' in b && b.prop)
      ? { obstacleProps: cfg.obstacles.flatMap((b) => ('min' in b && b.prop ? [b.prop] : [])) }
      : {}),
    ...(crossings.length ? { crossings } : {}),
    ...(soleTimeline.length ? { additionalSoleSamples } : {}),
    gravityMps2: cfg.gravityMps2,
    floorY: cfg.floorY,
    friction: cfg.friction,
    footprint: cfg.soles
      ? 'custom'
      : cfg.soleProfile === 'contour'
        ? 'Manny contour'
        : 'Manny scaled',
    contacts: cfg.contacts ? 'declared' : 'inferred',
    sampleHz: p.fps * cfg.substeps,
    dynamicsStep: cfg.dynamicsStep,
    samplesChecked: times.length,
    ...(times.length > initialCount
      ? { additionalFingerSamples: times.length - initialCount }
      : {}),
    dynamicSamples,
    supportSamples,
    flightSamples,
    spans: [...spans.values()],
    loopTravel,
    distributionCounts,
    ...(cfg.soleProfile === 'contour' ? { compressiveSamples } : {}),
    ...(standing ? { standing } : {}),
    ...(cfg.contacts
      ? { transfers: supportTransfers(supportHistory, p.fps, cfg.substeps, periodic) }
      : {}),
    coverage: {
      complete:
        dynamicSamples > 0 &&
        effortSamples === dynamicSamples &&
        !distributionCounts.infeasible &&
        !distributionCounts.unresolved,
      gaps,
    },
    peakMomentNm,
    floorTwist: twist.report,
    effortSamples,
    peak: {
      driftMm: round(worstDrift),
      gapMm: round(worstGap),
      penetrationMm: round(worstDepth),
      overlapMm: round(worstOverlap),
      supportExcessMm: numeric(worstOutside),
      bodyWeights: numeric(peakNormal),
      friction: numeric(peakFriction),
      flightMps2: numeric(worstFlight),
      flightTorqueNm: numeric(worstTorque),
    },
    warnings: [
      ...(effortSamples < dynamicSamples
        ? ['Joint load estimates omitted where ground forces or prop load paths are unresolved.']
        : []),
      ...(distributionCounts.unresolved
        ? [
            'Some contact forces could not be resolved. Inspect pressure margins and refine the support patches.',
          ]
        : []),
      ...(dynamicSamples
        ? []
        : ['No central acceleration samples. Extend the take or increase the sampling rate.']),
      ...(p.loop?.enabled && !periodic
        ? ['Only full-length loops with a repeated endpoint receive wrap checks.']
        : []),
      ...(cfg.contacts === undefined
        ? ['Support inferred from sole heights. Declare contacts for intentional holds and flight.']
        : []),
    ],
    ...(trace ? { samples } : {}),
    failures,
  };
}

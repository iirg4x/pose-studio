import { MathUtils, Vector3 } from 'three';
import { horizontal, measureShoe, orientation, round } from './contactGeometry';
import { physicalSettings, sides, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { sampleShoes } from './motionObservations';
import { inspectSpine } from './spine';
import { lowSole } from './soleCrossing';
import { landingMotion, passingClearance } from './footwork';
import { trunkFrame, trunkMotion } from './trunkMotion';
import { reviewStrides } from './walkReview';

import { startOfWalk, footContacts } from './startOfWalk';
import { inspectStart } from './inspectStart';
import { footPlacement, soleSeparation } from './footPlacement';
type Finding = {
  cue: 'bentSupport' | 'lowRecovery' | 'littleArmOpposition' | 'littleToeRoll';
  side: Side;
  frame: number;
  joint: string;
  measured: number;
  reference: number;
  unit: 'deg' | 'mm';
};

/** One transaction can inspect gait during the physical pass. Store only
 * measurements, never a mutable rig, control pose or cross-request cache. */
export function gaitSamples(sampler: PoseSampler, clip: Clip) {
  const p = clip.project,
    cfg = physicalSettings(sampler, clip, p.physicalModel ?? {});
  const { rig } = sampler;
  const shoes = sampleShoes(sampler, clip, cfg);
  const dt = Math.max(2, cfg.substeps);
  const velocity = new Vector3(...cfg.groundVelocity);
  const grounded = cfg.obstacles.flatMap((o) =>
    'min' in o && o.min[1] <= cfg.floorY + 1e-7 && o.max[1] > cfg.floorY ? [o] : [],
  );
  const up = new Vector3(0, 1, 0);
  const heading = (v: Vector3) => MathUtils.radToDeg(Math.atan2(v.x, v.z));
  // Only heel arrivals use the relative twist. Measure it directly from
  // the same solved rig as the legs, before the next observation.
  const contacts = new Set(cfg.contacts?.map((c) => c.from));
  const frameAt = (frame: number) => {
    const foot = (side: Side, shoulder: Vector3) => {
      const { start, mid, end } = sampler.chain(side === 'l' ? 'knee_l' : 'knee_r');
      const shoe = measureShoe(rig, side, shoes[side], cfg.floorY);
      const delta = (id: string) =>
        orientation(rig.bones.get(id + '_' + side)!.matrixWorld)
          .multiply(orientation(rig.rest.get(id + '_' + side)!.world).invert())
          .normalize();
      const knee = MathUtils.radToDeg(mid.clone().sub(start).angleTo(end.clone().sub(mid)));
      const line = shoe.toe.clone().sub(shoe.heel);
      const elbow = rig.position('lowerarm_' + side);
      const wrist = rig.position('hand_' + side);
      return {
        points: shoe.points,
        knee,
        obstacles: grounded.length
          ? grounded.filter((o) => lowSole(shoe.points, o)).map((o) => o.name)
          : undefined,
        shank: end.clone().sub(mid),
        ankle: end.y,
        kneePoint: mid,
        anklePoint: end,
        footVector: rig.position('ball_' + side).sub(end),
        clearance: shoe.min - cfg.floorY,
        patch: shoe.patch,
        heading: heading(line),
        pitch: MathUtils.radToDeg(Math.atan2(-line.y, Math.hypot(line.x, line.z))),
        hip: start,
        wrist,
        elbowBend: MathUtils.radToDeg(
          elbow.clone().sub(shoulder).angleTo(wrist.clone().sub(elbow)),
        ),
        heel: shoe.heel.addScaledVector(velocity, -frame / p.fps),
        leg: start.distanceTo(mid) + mid.distanceTo(end),
        toeBend: MathUtils.radToDeg(delta('foot').angleTo(delta('ball'))),
      };
    };
    const left = rig.position('upperarm_l'),
      right = rig.position('upperarm_r');
    const { points: leftSole, ...l } = foot('l', left),
      { points: rightSole, ...r } = foot('r', right);
    const delta = (name: string) =>
      orientation(rig.bones.get(name)!.matrixWorld).multiply(
        orientation(rig.rest.get(name)!.world).invert(),
      );
    const head = delta('head');
    const look = new Vector3(0, 0, 1).applyQuaternion(head);
    const rootYaw = heading(new Vector3(0, 0, 1).applyQuaternion(delta('root')));
    return {
      l,
      r,
      rootYaw,
      separation: soleSeparation(leftSole, rightSole),
      trunk: trunkFrame(rootYaw, head, delta('spine_04'), delta('pelvis'), left.clone().sub(right)),
      faceYaw: heading(look),
      twist: contacts.has(frame) ? inspectSpine(rig).pelvisToChest.twistDeg : undefined,
      pelvis: rig.position('pelvis').addScaledVector(velocity, -frame / p.fps),
      shoulderCenter: left
        .clone()
        .lerp(right, 0.5)
        .addScaledVector(velocity, -frame / p.fps),
      shoulders: left.sub(right).cross(up).normalize(),
      nod: MathUtils.radToDeg(Math.asin(MathUtils.clamp(look.y, -1, 1))),
      frame,
      root: rig.position('root'),
      forward: l.hip.clone().sub(r.hip).cross(up).normalize(),
    };
  };

  const rows = new Array<ReturnType<typeof frameAt>>(p.end * dt + 1);
  function capture(frame: number) {
    const index = Math.round(frame * dt);
    if (index / dt === frame) rows[index] = frameAt(frame);
  }
  function read() {
    // An audit with one subdivision leaves half-frame gaps. Gait still
    // samples those gaps for the original inspection cadence.
    for (let i = 0; i < rows.length; i++)
      if (!rows[i]) {
        sampler.solve(clip, i / dt);
        rows[i] = frameAt(i / dt);
      }
    return rows;
  }
  return { read, capture, dt, heading, velocity };
}

// Deliberately separate from validation. A low, guarded or stylized walk may
// be the intended performance. Check the solved body after edits, never the
// controller's requested angles, and never change keys or project settings.
export function inspectGait(
  sampler: PoseSampler,
  clip: Clip,
  measurements?: ReturnType<typeof gaitSamples>,
) {
  const { project: p } = clip;
  if (p.editing !== 'body') throw Error('Gait inspection requires a body clip.');
  const cfg = physicalSettings(sampler, clip, p.physicalModel ?? {});
  const loaded = !!(cfg.payloads.length || cfg.loads.length);
  if (cfg.contacts?.some((c) => c.relativeTo && c.effector.startsWith('foot_')))
    throw Error('Gait inspection requires a common floor for both feet.');
  const contacts = footContacts(cfg.contacts);
  const periodic = !!p.loop?.enabled && p.loop.start === 0 && p.loop.end === p.end;
  const swings = sides
    .flatMap((side) => {
      const spans = contacts[side];
      const list = spans.slice(1).map((span, i) => ({ side, previous: spans[i], span }));
      if (periodic && spans.length) {
        const start = spans[0],
          end = spans.at(-1)!;
        if (start.from === 0 && end.to === p.end && start !== end) {
          start.from = end.from - p.end;
          end.to = p.end + start.to;
        } else if (start.from > 0 && end.to < p.end) {
          list.push({
            side,
            previous: { from: end.from - p.end, to: end.to - p.end },
            span: start,
          });
        }
      }
      return list;
    })
    .sort((a, b) => a.span.from - b.span.from);
  if (!swings.length)
    throw Error('Declare foot contacts before and after at least one swing to inspect gait.');

  const { dt, heading, velocity, read } = measurements ?? gaitSamples(sampler, clip);
  const rows = read();
  const angleDiff = (a: number, b: number) => MathUtils.euclideanModulo(b - a + 180, 360) - 180;
  const displacement = rows.at(-1)!.root.clone().sub(rows[0].root);
  const travel = displacement.clone().addScaledVector(velocity, -p.end / p.fps);
  let distance = 0,
    turn = 0;
  const drift = velocity.clone().multiplyScalar(1 / (p.fps * dt));
  for (let i = 1; i < rows.length; i++) {
    distance += horizontal(
      rows[i].root
        .clone()
        .sub(rows[i - 1].root)
        .sub(drift),
    ).length();
    turn += angleDiff(rows[i - 1].rootYaw, rows[i].rootYaw);
  }
  const index = (i: number) => (i < 0 ? i + p.end * dt : i > p.end * dt ? i - p.end * dt : i);
  const contactHeel = (frame: number, side: Side) =>
    rows[index(frame * dt)][side].heel.clone().addScaledVector(travel, frame < 0 ? -1 : 0);
  const findings: Finding[] = [];
  const steps = swings.map(({ side, span, previous }, i) => {
    const other = side === 'l' ? 'r' : 'l';
    const lift = previous.to,
      land = span.from;
    const strike = rows[land * dt];
    const leg = strike[side].leg;
    const move = horizontal(strike[side].heel.clone().sub(contactHeel(previous.from, side)));
    const direction = move.lengthSq() > 1e-6 ? move.clone().normalize() : strike.forward;
    const opposite = contacts[other].find((c) => c.from <= land && c.to >= land);
    const length = opposite
      ? strike[side].heel.clone().sub(contactHeel(opposite.from, other)).dot(direction)
      : null;
    const prior = swings[i - 1] ?? (periodic ? swings.at(-1) : undefined);
    const next = swings[i + 1] ?? (periodic ? swings[0] : undefined);
    const interval = prior ? land - prior.span.from + (i === 0 ? p.end : 0) : 0;
    const cadence = prior?.side === other && interval > 0 ? (60 * p.fps) / interval : null;
    const handLead = strike[other].wrist.clone().sub(strike[side].wrist).dot(direction);
    const extremum = (
      from: number,
      to: number,
      read: (r: (typeof rows)[number][Side]) => number,
      min = false,
    ) => {
      let value = min ? Infinity : -Infinity,
        frame = from;
      for (let k = Math.ceil(from * dt); k <= Math.floor(to * dt); k++) {
        const sample = rows[index(k)],
          v = read(sample[side]);
        if (min ? v < value : v > value) {
          value = v;
          frame = sample.frame;
        }
      }
      return { frame: round(frame), value: round(value) };
    };
    const swingKneeDeg = extremum(lift, land, (r) => r.knee);
    const heelRiseMm = extremum(lift, land, (r) => 1000 * (r.heel.y - cfg.floorY));
    const toeRollDeg = extremum(previous.from, lift, (r) => r.toeBend);
    const complete = (periodic || span.to < p.end) && span.to - span.from >= 2;
    const t = (fraction: number) => land + fraction * (span.to - land);
    const loadingKneeDeg = complete ? extremum(land, t(0.35), (r) => r.knee) : null;
    const supportKneeDeg = complete ? extremum(t(0.4), t(0.82), (r) => r.knee, true) : null;
    const trunkTwistDeg = strike.twist!;
    // Contextual cues for ordinary straight-through walking only. Avoid
    // initiation, closure, very short steps and changes of direction.
    const through = !!(
      cadence &&
      opposite &&
      length !== null &&
      length > 0.38 * leg &&
      direction.dot(strike.forward) > 0.82 &&
      next?.side === other
    );
    const obstacles = new Set<string>();
    if (cfg.obstacles.length)
      for (let j = lift * dt; j <= land * dt; j++)
        for (const name of rows[index(j)][side].obstacles ?? []) obstacles.add(name);
    if (through && !loaded && !obstacles.size) {
      const record = (
        cue: Finding['cue'],
        joint: string,
        m: { frame: number; value: number },
        reference: number,
        unit: Finding['unit'],
      ) => {
        findings.push({
          cue,
          side,
          joint: joint + '_' + side,
          frame: m.frame,
          measured: round(m.value),
          reference: round(reference),
          unit,
        });
      };
      if (supportKneeDeg && supportKneeDeg.value > 19)
        record('bentSupport', 'knee', supportKneeDeg, 19, 'deg');
      if (heelRiseMm.value < leg * 185) record('lowRecovery', 'foot', heelRiseMm, leg * 185, 'mm');
      if (handLead < leg * 0.065)
        record(
          'littleArmOpposition',
          'hand',
          { frame: land, value: handLead * 1000 },
          leg * 65,
          'mm',
        );
      if ((periodic || previous.from > 0) && toeRollDeg.value < 4)
        record('littleToeRoll', 'ball', toeRollDeg, 4, 'deg');
    }
    return {
      side,
      lift: lift < 0 ? lift + p.end : lift,
      land,
      through,
      ...(obstacles.size ? { obstacles: [...obstacles] } : {}),
      headingDeg: {
        root: round(strike.rootYaw),
        foot: round(strike[side].heading),
        pelvis: round(heading(strike.forward)),
        shoulders: round(heading(strike.shoulders)),
        face: round(strike.faceYaw),
      },
      stepLengthM: length === null ? null : round(length),
      stepsPerMinute: cadence === null ? null : round(cadence),
      clearance: passingClearance(rows, side, lift, land, dt),
      release: landingMotion(
        rows,
        side,
        lift < 0 ? lift + p.end : lift,
        p.fps,
        dt,
        periodic ? displacement : undefined,
      ),
      releaseKneeDeg: round(rows[index(lift * dt)][side].knee),
      landing: landingMotion(rows, side, land, p.fps, dt, periodic ? displacement : undefined),
      swingKneeDeg,
      heelRiseMm,
      toeRollDeg,
      strikeKneeDeg: round(strike[side].knee),
      loadingKneeDeg,
      supportKneeDeg,
      oppositeWristLeadMm: round(handLead * 1000),
      trunkTwistDeg,
    };
  });
  return {
    samples: rows.length,
    footPlacement: footPlacement(rows, steps, dt),
    start: inspectStart(
      startOfWalk(cfg.contacts, !!p.loop?.enabled, p.fps, p.end),
      rows,
      dt,
      p.fps,
      cfg,
    ),
    trunk: trunkMotion(rows, p.fps, dt, periodic),
    route: {
      rootPathM: round(distance),
      displacementM: travel.toArray().map((x) => round(x)),
      turnDeg: round(turn),
      endYawDeg: round(rows.at(-1)!.rootYaw),
    },
    steps,
    findings,
    review: reviewStrides(
      rows,
      steps,
      travel,
      dt,
      p.fps,
      periodic,
      loaded,
      sides.filter((side) => cfg.payloads.some((item) => item.body === `hand_${side}`)),
    ),
  };
}

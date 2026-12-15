import { MathUtils, Quaternion, Vector3 } from 'three';
import { sample, type ControlId, type V3 } from '../core/model';
import { armAim, indexPad, pointedGrip } from './armAim';
import { orientation, round, xyz } from './contactGeometry';
import { blendElbow } from './gesture';
import { hinge } from './physics';
import { contactGrid } from './springReaction';
import { mountPad } from './pressPad';
import { keyControl } from './keys';
import {
  physicalSettings,
  range,
  sides,
  vector,
  type Side,
  type Contact,
  type ExternalLoad,
} from './physicalModel';
import { checkFrame, type Clip, type PoseSampler } from './poseSampler';
import { supportForEdit } from './strideBalance';
import { bake, directTrack, smooth, vec, type Write } from './worldTracks';

export interface PressOptions {
  side: Side;
  target: V3;
  from: number;
  arrive: number;
  leave: number;
  to: number;
  forceN?: number;
  /** Positive travel mounts a visible spring panel facing the approaching hand. */
  travelM?: number;
  direction?: V3;
  requireMm?: number;
}
const { clamp, lerp } = MathUtils;
const ease = (x: number) => smooth(clamp(x, 0, 1));

/** Place the skinned fingertip on a mark while fitting the body back over
 * its existing pressure path. Reaching moves the COM and the resulting
 * hip correction moves the shoulder, so solve both successively. */
export function press(sampler: PoseSampler, clip: Clip, op: PressOptions) {
  const { project: p } = clip,
    { rig } = sampler;
  const { side, from, arrive, leave, to, target, forceN = 10, travelM = 0, requireMm = 2 } = op;
  if (!sides.includes(side)) throw Error('Choose l or r for the pressing hand.');
  vector(target, 'press target');
  range(forceN, 'peak press force in newtons', 0, 300);
  range(requireMm, 'requireMm', 0, 100);
  if (travelM !== 0) {
    range(travelM, 'button travel in metres', 0.001, 0.025);
    range(forceN, 'spring reaction', 0.01, 300);
    range(target[1] - (p.physicalModel?.floorY ?? 0), 'panel height', 0.25, 3);
  }
  const times = [from, arrive, leave, to];
  for (const f of times) checkFrame(p, f);
  if (!times.every(Number.isInteger) || arrive - from < 4 || leave - arrive < 2 || to - leave < 4)
    throw Error('Use ordered integer frames for approach, press and recovery.');
  const hand = side === 'l' ? 'hand_l' : 'hand_r';
  const finger = 'index_03_' + side;
  const collar = 'clavicle_' + side;
  const current = p.physicalModel;
  if (!current?.contacts?.length)
    throw Error('Start a press from a planted take with declared foot contacts.');
  if (
    current.payloads?.some((q) => q.body === hand) ||
    current.contacts.some((q) => q.effector === hand && q.from <= to && from <= q.to)
  )
    throw Error('The selected hand is occupied. Choose a free hand or another interval.');
  const grid = Math.max(2, current.substeps ?? 2);
  const ids = ['shoulder', 'upperarm', 'forearm', 'wrist'].map(
    (k) => (k + '_' + side) as ControlId,
  );
  for (const id of ids) directTrack(p, id, from, to, false, grid);
  directTrack(p, hand, from, to, true, grid);
  const mark = vec(target);
  const facing = (frame: number) =>
    new Vector3(0, 0, 1)
      .applyQuaternion(new Quaternion(...sample(p.tracks.root, frame).q))
      .setY(0)
      .normalize();
  if (op.direction !== undefined) vector(op.direction, 'press direction');
  const direction = op.direction ? vec(op.direction) : facing(arrive);
  if (direction.lengthSq() < 1e-8) throw Error('Give the press a nonzero direction.');
  direction.normalize();
  if (travelM && Math.abs(direction.y) > 1e-10)
    throw Error('Aim horizontally into an upright spring panel.');
  const markAt = (f: number) =>
    mark
      .clone()
      .addScaledVector(
        direction,
        travelM *
          (f <= arrive || f >= leave
            ? 0
            : Math.sin((Math.PI * (f - arrive)) / (leave - arrive)) ** 2),
      );
  const pad = indexPad(side);
  const refit = supportForEdit(sampler, clip, true, { from, to })!;
  const contact: Contact = {
    effector: hand,
    marker: finger,
    from: arrive,
    to: leave,
    offset: pad,
    target: [...target],
  };
  const load: ExternalLoad = {
    body: finger,
    offset: pad,
    from: arrive,
    to: leave,
    forceN: direction.clone().multiplyScalar(-forceN).toArray(),
    envelope: 'pulse',
  };
  if (travelM) {
    const spring = (load.spring = {
      cap: `prop:press_cap_${side}`,
      post: `prop:press_post_${side}`,
      origin: [...target],
      travelM,
    });
    mountPad(p, spring, direction, markAt, arrive, leave, grid);
    contact.target = [0, 0, 0];
    contact.relativeTo = spring.cap;
    delete load.envelope;
  }
  p.physicalModel = {
    ...current,
    contacts: [...current.contacts, contact].sort((a, b) => a.from - b.from),
    ...(forceN ? { loads: [...(current.loads ?? []), load] } : {}),
  };
  const cfg = physicalSettings(sampler, clip, p.physicalModel);
  const bind = orientation(rig.rest.get(collar)!.world);
  const aim = armAim(rig, side);
  const bend = hinge(rig, 'lowerarm_' + side).axis;
  const frames = Array.from({ length: (to - from) * grid + 1 }, (_, i) => {
    const f = (from * grid + i) / grid;
    const u = (f - from) / (arrive - from),
      w = (to - f) / (to - leave);
    const weights = (rise: number, fall: number) =>
      ease((u - rise) / (1 - rise)) * ease((w - fall) / (1 - fall));
    const blend = [weights(0, 0.08), weights(0.16, 0.15), weights(0, 0), weights(0.15, 0.07)];
    // Flex early so the wrist cuts across the arc of a straight arm.
    // Let the elbow open in the final approach, then fold it on withdrawal.
    const phase = f < arrive ? u : f > leave ? w : 1;
    const sweep = Math.sin(Math.PI * phase) ** 2;
    const fold = MathUtils.degToRad((f < arrive ? 32 : 25) * sweep * (1.15 - 0.3 * phase));
    const grip = sample(p.tracks[hand], f).grip.map((v, j) =>
      lerp(v, pointedGrip[j], weights(0.08 + 0.025 * j, 0.025 * j)),
    );
    return {
      f,
      forward: facing(f),
      blend,
      fold,
      grip,
      original: ids.map((id) => new Quaternion(...sample(p.tracks[id], f).q)),
    };
  });
  const controls: ControlId[] = [...ids, hand, 'hips'];
  let support,
    iterations = 0;
  let worst = { frame: arrive, errorMm: Infinity };
  const fingertip = () => vec(pad).applyMatrix4(rig.bones.get(finger)!.matrixWorld);
  const poses: { frame: number; point: V3; target: V3; errorMm: number }[] = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    const edits: Write[] = [];
    for (const { f, forward, blend, fold, original } of frames) {
      sampler.solve(clip, f);
      const basis = orientation(rig.bones.get(collar)!.matrixWorld)
        .multiply(new Quaternion(...sample(p.tracks[ids[0]], f).q).invert())
        .multiply(bind.clone().invert())
        .normalize();
      const source = rig.position(collar);
      const goal = markAt(f);
      const toward = goal.clone().sub(source);
      if (toward.dot(forward) < 0.1 || toward.clone().normalize().dot(direction) < 0.25)
        throw Error('Turn toward the press target at frame ' + f + '.');
      const goals = aim('press', basis, source, forward, goal, 0, 0);
      ids.forEach((id, j) => {
        const q =
          j === 2
            ? blendElbow(original[j], goals[j], blend[j])
            : original[j].clone().slerp(goals[j], blend[j]);
        if (j === 2) q.premultiply(new Quaternion().setFromAxisAngle(bend, fold));
        edits.push({ id, frame: f, patch: { q: q.toArray() } });
      });
    }
    // Both the tip and cap advance on the same clock. Independent clamped
    // tangents on the arm can separate the two between authored samples.
    bake(p, edits, 'linear', grid);
    if (!attempt) for (const { f, grip } of frames) keyControl(p, hand, f, { grip });
    support = refit(cfg, side);
    for (const id of support.turnControls ?? []) if (!controls.includes(id)) controls.push(id);
    iterations++;
    const prior = worst.errorMm;
    worst = { frame: arrive, errorMm: -1 };
    poses.length = 0;
    for (let i = arrive * grid; i <= leave * grid; i++) {
      const frame = i / grid;
      sampler.solve(clip, frame);
      const observed = fingertip(),
        target = markAt(frame),
        errorMm = observed.distanceTo(target) * 1000;
      if (errorMm > worst.errorMm) worst = { frame, errorMm };
      poses.push({
        frame: round(frame),
        point: xyz(observed),
        target: xyz(target),
        errorMm: round(errorMm),
      });
    }
    if (worst.errorMm <= Math.min(0.08, requireMm) || Math.abs(prior - worst.errorMm) < 0.002)
      break;
  }
  // Verify between the solved keys against the actual editable target.
  const verifyGrid = contactGrid(p.fps, grid);
  for (let i = arrive * verifyGrid; i <= leave * verifyGrid; i++) {
    if (i % (verifyGrid / grid) === 0) continue;
    const frame = i / verifyGrid,
      values = sampler.solve(clip, frame);
    const actual = load.spring ? vec(values[load.spring.cap].p) : mark;
    const errorMm = fingertip().distanceTo(actual) * 1000;
    if (errorMm > worst.errorMm) worst = { frame, errorMm };
  }
  if (worst.errorMm > requireMm + 1e-6)
    throw Error(
      'Fingertip ' +
        finger +
        ' missed by ' +
        round(worst.errorMm) +
        ' mm at frame ' +
        round(worst.frame) +
        '. Bring the mark closer or turn the shoulder.',
    );
  return {
    side,
    from,
    arrive,
    leave,
    to,
    target: xyz(mark),
    direction: xyz(direction),
    forceN,
    contact,
    iterations,
    controls,
    support,
    ...(load.spring ? { spring: load.spring, stiffnessNpm: round(forceN / travelM) } : {}),
    worst: { frame: round(worst.frame), errorMm: round(worst.errorMm) },
    poses,
  };
}

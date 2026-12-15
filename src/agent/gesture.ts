import { MathUtils, Quaternion, Vector3 } from 'three';
import { sample, type ControlId, type V3 } from '../core/model';
import { armAim, openGrip, palmNormal, pointedGrip } from './armAim';
import { orientation, round, xyz } from './contactGeometry';
import { keyControl } from './keys';
import { jointResponse } from './physics';
import { range, sides, vector, type Side } from './physicalModel';
import { checkFrame, type Clip, type PoseSampler } from './poseSampler';
import { supportForEdit } from './strideBalance';
import { bake, directTrack, smooth, vec, type Write } from './worldTracks';

export interface GestureOptions {
  kind: 'wave' | 'point';
  side: Side;
  target: V3;
  from: number;
  arrive: number;
  leave: number;
  to: number;
  beats?: number;
  amplitude?: number;
  preserveSupport?: boolean;
  requireDeg?: number;
}
const { clamp, lerp, radToDeg } = MathUtils;
const gate = (x: number) => smooth(clamp(x, 0, 1));
export const blendElbow = (a: Quaternion, b: Quaternion, t: number) => {
  // Interpolating two bent and differently pronated arms in one
  // rotation may introduce a lateral elbow bend at mid-gesture.
  const roll = (q: Quaternion) => new Quaternion(q.x, 0, 0, q.w).normalize();
  const x = roll(a),
    y = roll(b);
  const swing = (q: Quaternion, r: Quaternion) => q.clone().multiply(r.clone().invert());
  return swing(a, x).slerp(swing(b, y), t).multiply(x.slerp(y, t)).normalize();
};

export function gesture(sampler: PoseSampler, clip: Clip, op: GestureOptions) {
  const { project: p } = clip,
    { rig } = sampler;
  const { kind, side, target, from, arrive, leave, to, amplitude = 1, requireDeg } = op;
  if (kind !== 'wave' && kind !== 'point') throw Error('Choose wave or point for a gesture.');
  if (!sides.includes(side)) throw Error('Choose the left or right hand with l or r.');
  vector(target, 'gesture target');
  for (const t of [from, arrive, leave, to]) checkFrame(p, t);
  if (
    ![from, arrive, leave, to].every(Number.isInteger) ||
    arrive - from < 3 ||
    leave < arrive ||
    to - leave < 3
  )
    throw Error('Use ordered integer gesture frames with room to raise and lower the arm.');
  const wave = kind === 'wave';
  if (!wave && (op.beats !== undefined || op.amplitude !== undefined))
    throw Error('Use beats and amplitude only for a wave.');
  const beats = wave ? (op.beats ?? clamp(Math.round(((leave - arrive) * 1.55) / p.fps), 1, 8)) : 0;
  if (wave && (!Number.isInteger(beats) || beats < 1 || beats > 8 || leave - arrive < 6 * beats))
    throw Error('Allow at least six frames per wave beat. Choose one to eight beats.');
  range(amplitude, 'amplitude', 0.1, 1.4);
  if (requireDeg !== undefined) range(requireDeg, 'requireDeg', 0, 180);
  const hand = ('hand_' + side) as ControlId;
  if (
    p.physicalModel?.payloads?.some((q) => q.body === hand) ||
    p.physicalModel?.contacts?.some((q) => q.effector === hand && q.from <= to && from <= q.to)
  )
    throw Error('The selected hand is occupied. Choose the free side or a different interval.');
  const sub = p.physicalModel?.substeps ?? 2;
  if (![1, 2, 3, 4].includes(sub)) throw Error('Invalid gesture sampling.');
  const grid = sub > 2 ? sub : 1,
    rate = grid * p.fps;
  const ids = ['shoulder', 'upperarm', 'forearm', 'wrist'].map(
    (k) => (k + '_' + side) as ControlId,
  );
  for (const id of ids) directTrack(p, id, from, to, false, grid);
  directTrack(p, hand, from, to, true, grid);
  const refit = supportForEdit(
    sampler,
    clip,
    op.preserveSupport ?? !!p.physicalModel?.contacts?.length,
    { from, to },
  );
  const frames = Array.from({ length: (to - from) * grid + 1 }, (_, i) => (from * grid + i) / grid);
  const mark = vec(target),
    collar = 'clavicle_' + side;
  const pose = armAim(rig, side);
  const bell = frames.map((f) => {
    const u = (f - arrive) / Math.max(1, leave - arrive);
    const fade =
      gate((f - arrive + 0.24 * (arrive - from)) / (0.24 * (arrive - from))) *
      gate((leave + 0.22 * (to - leave) - f) / (0.22 * (to - leave)));
    return amplitude * fade * Math.sin(2 * Math.PI * beats * u) * (1.08 - 0.16 * clamp(u, 0, 1));
  });
  const sweep = jointResponse(bell, rate, 5.1, 0.84);
  const flick = jointResponse(bell, rate, 3.7, 0.68);
  const ease = (early: number, late: number, frequency: number) => {
    const values = frames.map((f) => {
      const rise = (f - from) / (arrive - from),
        fall = (f - leave) / (to - leave);
      return gate((rise - early) / (0.88 - early)) * (1 - gate((fall - late) / (0.83 - late)));
    });
    return jointResponse(values, rate, frequency, 0.83).map(
      (x, i) => clamp(x, 0, 1) * gate((to - frames[i]) / (0.3 * (to - leave))),
    );
  };
  const envelopes = [
    ease(0, 0, 6),
    ease(0.04, 0.025, 6.3),
    ease(0, 0.09, 6.1),
    ease(0.15, 0.14, 5.6),
  ];
  const digits = [0.1, 0.075, 0.12, 0.16, 0.22].map((delay, j) =>
    ease(delay, 0.05 + j * 0.025, 6.4 - j * 0.3),
  );
  const edits: Write[] = [],
    grips: Write[] = [];
  const bind = orientation(rig.rest.get(collar)!.world);
  const at = (name: string) => rig.position(name);
  const targetGrip = wave ? openGrip : pointedGrip;
  for (const [i, frame] of frames.entries()) {
    sampler.solve(clip, frame);
    const values = ids.map((id) => new Quaternion(...sample(p.tracks[id], frame).q));
    const before = orientation(rig.bones.get(collar)!.matrixWorld)
      .multiply(values[0].clone().invert())
      .multiply(bind.clone().invert())
      .normalize();
    const forward = new Vector3(0, 0, 1)
      .applyQuaternion(new Quaternion(...sample(p.tracks.root, frame).q))
      .setY(0)
      .normalize();
    const source = at(collar),
      dir = mark.clone().sub(source);
    if (dir.length() < (wave ? 0.42 : 0.82) || dir.clone().normalize().dot(forward) < -0.35)
      throw Error(
        'Gesture target too close or behind the shoulder at frame ' +
          frame +
          '. Turn toward it or choose a farther mark.',
      );
    const goals = pose(kind, before, source, forward, mark, sweep[i], flick[i]);
    for (const [j, id] of ids.entries()) {
      const t = envelopes[j][i];
      const q = j === 2 ? blendElbow(values[j], goals[j], t) : values[j].slerp(goals[j], t);
      edits.push({ id, frame, patch: { q: q.toArray() } });
    }
    const grip = sample(p.tracks[hand], frame).grip.map((x, j) =>
      lerp(x, targetGrip[j], digits[j][i]),
    );
    grips.push({ id: hand, frame, patch: { grip } });
  }
  const controls = bake(p, edits, 'bezier', grid);
  for (const q of grips) keyControl(p, q.id, q.frame, q.patch);
  controls.push(hand);
  const support = refit?.();
  if (support) controls.push('hips', ...(support.turnControls ?? []));
  const keyIndex = (u: number) => Math.round((arrive + u * (leave - arrive)) * sub);
  const markers = new Set([from * sub, keyIndex(0), keyIndex(0.5), keyIndex(1), to * sub]);
  const arcs = Array.from({ length: beats }, (_, j) => {
    const start = keyIndex(j / beats),
      end = keyIndex((j + 1) / beats);
    markers.add(keyIndex((j + 0.25) / beats));
    markers.add(keyIndex((j + 0.75) / beats));
    return { start, end, high: -Infinity, low: Infinity, outer: start, inner: start };
  });
  let previous: Vector3 | undefined,
    fastest = { from, to: from, speedMps: 0 };
  const measured = [];
  let worst = { frame: arrive, errorDeg: -1 },
    peak = { frame: from, heightM: -Infinity };
  for (let i = from * sub; i <= to * sub; i++) {
    const frame = i / sub;
    sampler.solve(clip, frame);
    const wrist = at(hand);
    const origin = wave ? wrist : at('index_01_' + side);
    const direction = wave
      ? palmNormal(at, side)
      : at('index_03_' + side)
          .sub(origin)
          .normalize();
    const errorDeg = radToDeg(direction.angleTo(mark.clone().sub(origin)));
    if (previous) {
      const speedMps = wrist.distanceTo(previous) * sub * p.fps;
      if (speedMps > fastest.speedMps) fastest = { from: (i - 1) / sub, to: frame, speedMps };
    }
    previous = wrist;
    if (frame >= arrive && frame <= leave) {
      if (errorDeg > worst.errorDeg) worst = { frame, errorDeg };
      if (wave) {
        // Subtract shoulder translation and turn with the target, so
        // walking across the scene cannot masquerade as a wave.
        const shoulder = at('upperarm_' + side);
        const across = new Vector3(0, 1, 0)
          .cross(mark.clone().sub(shoulder))
          .normalize()
          .multiplyScalar(side === 'l' ? 1 : -1);
        const x = wrist.clone().sub(shoulder).dot(across);
        for (const arc of arcs) {
          if (i < arc.start || i > arc.end) continue;
          if (x > arc.high) {
            arc.high = x;
            arc.outer = i;
          }
          if (x < arc.low) {
            arc.low = x;
            arc.inner = i;
          }
        }
      }
    }
    if (wrist.y > peak.heightM) peak = { frame, heightM: wrist.y };
    if (markers.has(i))
      measured.push({
        frame: round(frame),
        wrist: xyz(wrist),
        direction: xyz(direction),
        errorDeg: round(errorDeg),
      });
  }
  if (requireDeg !== undefined && worst.errorDeg > requireDeg + 1e-6)
    throw Error(
      'Gesture missed at frame ' +
        round(worst.frame) +
        ' by ' +
        round(worst.errorDeg) +
        ' degrees.',
    );
  return {
    controls,
    kind,
    side,
    target,
    from,
    arrive,
    leave,
    to,
    ...(wave
      ? {
          beats,
          amplitude,
          sweep: arcs.map((a, j) => ({
            beat: j + 1,
            outerFrame: round(a.outer / sub),
            innerFrame: round(a.inner / sub),
            spanM: round(a.high - a.low),
          })),
        }
      : {}),
    ...(support ? { support } : {}),
    fastest: {
      from: round(fastest.from),
      to: round(fastest.to),
      speedMps: round(fastest.speedMps),
    },
    direction: wave ? 'palm' : 'index',
    measured,
    peak: { frame: round(peak.frame), heightM: round(peak.heightM) },
    worst: { frame: round(worst.frame), errorDeg: round(worst.errorDeg) },
  };
}

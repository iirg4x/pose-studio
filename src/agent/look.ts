import { MathUtils, Quaternion, Vector3 } from 'three';
import { sample, type ControlId, type V3 } from '../core/model';
import { orientation, position, round, xyz } from './contactGeometry';
import { angularResponse } from './physics';
import { shape, range, vector } from './physicalModel';
import { checkFrame, type Clip, type PoseSampler } from './poseSampler';
import { spineChain } from './spine';
import { supportForEdit } from './strideBalance';
import { bake, directTrack, smooth, vec, type Write } from './worldTracks';

export interface LookOptions {
  points: { frame: number; p: V3 }[];
  spineShare?: number;
  lockGaze?: boolean;
  preserveSupport?: boolean;
  responseHz?: number;
  dampingRatio?: number;
  requireDeg?: number;
}

export interface GlanceOptions {
  from: number;
  to: number;
  target: V3;
  arrive?: number;
  leave?: number;
  attention?: number;
  spineShare?: number;
  responseHz?: number;
  preserveSupport?: boolean;
}

type Window = { arrive: number; leave: number; attention: number };

// A windowed glance layers onto the original orientation. It can start
// and finish mid-stride, leaving any pre-existing nod and follow-through.
export function glance(sampler: PoseSampler, clip: Clip, op: GlanceOptions) {
  const p = clip.project,
    { from, to, target, attention = 0.86, spineShare = 0.24, responseHz = 4.6 } = op;
  checkFrame(p, from);
  checkFrame(p, to);
  vector(target, 'glance target');
  range(attention, 'attention', 0.01, 1);
  const duration = to - from;
  const arrive =
    op.arrive ?? from + Math.min(Math.floor(duration * 0.4), Math.max(3, Math.round(p.fps * 0.45)));
  const leave =
    op.leave ?? to - Math.min(Math.floor(duration * 0.44), Math.max(3, Math.round(p.fps * 0.56)));
  if (
    ![from, to, arrive, leave].every(Number.isInteger) ||
    arrive - from < 2 ||
    arrive > leave ||
    to - leave < 2
  )
    throw Error('Use ordered glance frames with room to turn and return before the end.');
  const options: LookOptions = {
    points: [
      { frame: from, p: target },
      { frame: to, p: target },
    ],
    responseHz,
    spineShare,
    preserveSupport:
      op.preserveSupport === undefined ? !!p.physicalModel?.contacts?.length : op.preserveSupport,
  };
  return lookAt(sampler, clip, options, { arrive, leave, attention });
}

const neck = ['neck_01', 'neck_02', 'head'] as const;
const forward = (rotation: Quaternion) => new Vector3(0, 0, 1).applyQuaternion(rotation);
const fraction = (q: Quaternion, w: number) => new Quaternion().slerp(q, w);

/** Aim the face at a world mark. Split a common world-space rotation among
 * the selected joints, using each *original* parent frame before applying
 * the edits. A proximal turn also moves the head. Refine that lever arm in
 * the original chain before applying the optional motor response. */
export function lookAt(sampler: PoseSampler, clip: Clip, op: LookOptions, window?: Window) {
  const { project: p } = clip,
    { rig } = sampler;
  const { points, spineShare = 0, responseHz, dampingRatio = 0.82, requireDeg } = op;
  if (!Array.isArray(points) || !points.length || points.length > p.end + 1)
    throw Error('Give at least one ordered look target.');
  for (const [i, point] of points.entries()) {
    shape(point, ['p', 'frame']);
    checkFrame(p, point.frame);
    vector(point.p, 'look target');
    if (!Number.isInteger(point.frame) || (i && point.frame <= points[i - 1].frame))
      throw Error('Order look targets by increasing display frame.');
  }
  range(spineShare, 'spineShare', 0, 1);
  if (op.lockGaze !== undefined && typeof op.lockGaze !== 'boolean')
    throw Error('lockGaze must be boolean.');
  if (op.lockGaze && spineShare === 1)
    throw Error('Leave a neck contribution for gaze stabilization.');
  if (responseHz !== undefined) range(responseHz, 'responseHz', 0.1, 30);
  if (op.dampingRatio !== undefined && responseHz === undefined)
    throw Error('Use dampingRatio with responseHz.');
  range(dampingRatio, 'dampingRatio', 0.1, 4);
  if (requireDeg !== undefined) range(requireDeg, 'requireDeg', 0, 180);
  const from = points[0].frame,
    to = points.at(-1)!.frame;
  const chain: { control: ControlId; bone: string; weight: number; speed: number }[] = [
    ...spineChain.map((row, i) => ({
      ...row,
      weight: [0.08, 0.15, 0.23, 0.29, 0.25][i] * spineShare,
      speed: 0.47 + 0.05 * i,
    })),
    ...neck.map((id, i) => ({
      control: id,
      bone: id,
      weight: [0.31, 0.29, 0.4][i] * (1 - spineShare),
      speed: 0.9 + 0.1 * i,
    })),
  ].filter((j) => j.weight > 0);
  const sub = p.physicalModel?.substeps ?? 2;
  if (![1, 2, 3, 4].includes(sub)) throw Error('Invalid look target sampling.');
  const grid = sub > 2 ? sub : 1;
  const time = (i: number) => (from * grid + i) / grid;
  for (const j of chain) directTrack(p, j.control, from, to, false, grid);
  const refit = supportForEdit(sampler, clip, op.preserveSupport);
  const at = (name: string) => rig.bones.get(name)!.matrixWorld;
  const bind = (name: string) => orientation(rig.rest.get(name)!.world);
  const face = () => forward(orientation(at('head')).multiply(bind('head').invert()));
  function target(f: number) {
    let j = 0;
    while (j + 1 < points.length && points[j + 1].frame <= f) j++;
    const a = points[j],
      b = points[j + 1];
    return b ? vec(a.p).lerp(vec(b.p), smooth((f - a.frame) / (b.frame - a.frame))) : vec(a.p);
  }
  const inputs = Array.from({ length: (to - from) * grid + 1 }, (_, i) => {
    const frame = time(i);
    sampler.solve(clip, frame);
    const base = face(),
      goal = target(frame);
    const head = position(at('head'));
    const rows = chain.map(({ bone, control }) => {
      const local = new Quaternion(...sample(p.tracks[control], frame).q).normalize();
      // Recover the world rotation immediately before this local FK offset.
      const parent = orientation(at(bone)).multiply(local.clone().invert());
      return { parent, local, origin: position(at(bone)) };
    });
    const source = rows[0].origin;
    let q = new Quaternion(),
      eye = head;
    for (let pass = 0; pass < 8; pass++) {
      const direction = goal.clone().sub(eye);
      if (direction.length() < 0.05)
        throw Error('Look target too close to the head at frame ' + frame + '.');
      const unit = direction.normalize();
      if (base.dot(unit) < -0.99999)
        throw Error('Add an intermediate mark for a turn directly behind the head.');
      q.setFromUnitVectors(base, unit);
      let sum = 0;
      const next = source.clone();
      rows.forEach((row, j) => {
        sum += chain[j].weight;
        const end = rows[j + 1]?.origin ?? head;
        next.add(end.clone().sub(row.origin).applyQuaternion(fraction(q, sum)));
      });
      if (next.distanceTo(eye) < 1e-7) break;
      eye = next;
    }
    return { rows, q, base, goal, head };
  });
  const drives = chain.map(({ weight, speed }) => {
    const ramp = (x: number) => smooth(MathUtils.clamp(x, 0, 1));
    const desired = inputs.map((row, i) => {
      if (!window) return fraction(row.q, weight);
      const f = time(i);
      // The face leads and the thorax follows. Leave time for the
      // damped response to settle on the original moving orientation.
      const span = window.arrive - from,
        out = to - window.leave;
      const lag = speed < 0.8 ? 0.14 : 0;
      const turn = ramp((f - from - span * lag) / (span * 0.79));
      const release = 1 - ramp((f - window.leave - out * lag) / (out * 0.72));
      return fraction(row.q, weight * turn * release * window.attention);
    });
    const result =
      responseHz === undefined
        ? desired
        : angularResponse(desired, p.fps * grid, responseHz * speed, dampingRatio, 0.02);
    if (window)
      result.forEach((q, i) => {
        // Smooth out the very end of the response, including its slope.
        const amount = ramp((to - from - i / grid) / (0.44 * (to - window.leave)));
        if (amount < 1) q.copy(fraction(q, amount));
      });
    return result;
  });
  // Let the ribcage continue responding to its damped goal while the neck
  // compensates for the remaining tracking error. Distribute the correction
  // across the full neck in the space of the original solved world prefixes.
  if (op.lockGaze)
    inputs.forEach(({ rows, base, goal, head }, i) => {
      const first = chain.length - neck.length;
      const prefix = new Quaternion();
      const cumulative = drives.map((drive) => prefix.multiply(drive[i]).clone());
      const inverse = prefix.clone().invert();
      const start = rows[0].origin.clone();
      const offset = (j: number) => (rows[j + 1]?.origin ?? head).clone().sub(rows[j].origin);
      for (let j = 0; j < first; j++) start.add(offset(j).applyQuaternion(cumulative[j]));
      let correction = new Quaternion();
      for (let pass = 0; pass < 8; pass++) {
        const eye = start.clone();
        let parent = first ? cumulative[first - 1] : new Quaternion();
        let amount = 0;
        for (let j = first; j < chain.length; j++) {
          amount += chain[j].weight / (1 - spineShare);
          const world = cumulative[j].clone().multiply(fraction(correction, amount));
          drives[j][i] = parent.clone().invert().multiply(world).normalize();
          eye.add(offset(j).applyQuaternion(world));
          parent = world;
        }
        const desired = new Quaternion().setFromUnitVectors(
          base,
          goal.clone().sub(eye).normalize(),
        );
        const next = inverse.clone().multiply(desired);
        if (next.angleTo(correction) < 1e-7) break;
        correction = next;
      }
    });
  const edits: Write[] = [];
  chain.forEach(({ control }, j) => {
    const drive = drives[j];
    inputs.forEach(({ rows }, i) => {
      const { parent, local } = rows[j];
      const q = parent
        .clone()
        .invert()
        .multiply(drive[i])
        .multiply(parent)
        .multiply(local)
        .normalize();
      edits.push({ id: control, frame: time(i), patch: { q: q.toArray() } });
    });
  });
  const controls = bake(p, edits, 'bezier', grid);
  const support = refit?.();
  if (support) controls.push('hips');
  const measured = [];
  let worst: { frame: number; errorDeg: number } | undefined;
  const markers = new Set(points.map((q) => q.frame));
  if (window) {
    markers.add(window.arrive);
    markers.add(window.leave);
    markers.add(Math.round((window.arrive + window.leave) / 2));
  }
  let peak = { frame: from, turnDeg: 0 };
  for (let i = from * sub; i <= to * sub; i++) {
    const frame = i / sub;
    sampler.solve(clip, frame);
    const actual = face(),
      goal = target(frame),
      direction = goal.clone().sub(position(at('head')));
    if (direction.length() < 0.05)
      throw Error('Look target too close to the solved head at frame ' + frame + '.');
    const errorDeg = MathUtils.radToDeg(direction.angleTo(actual));
    if (
      (!window || (frame >= window.arrive && frame <= window.leave)) &&
      (!worst || worst.errorDeg < errorDeg)
    )
      worst = { frame, errorDeg };
    if (window && Number.isInteger(frame)) {
      const turnDeg = MathUtils.radToDeg(actual.angleTo(inputs[(frame - from) * grid].base));
      if (turnDeg > peak.turnDeg) peak = { frame, turnDeg: round(turnDeg) };
    }
    if (markers.has(frame))
      measured.push({ frame, target: xyz(goal), forward: xyz(actual), errorDeg: round(errorDeg) });
  }
  if (requireDeg !== undefined && worst!.errorDeg > requireDeg + 1e-6)
    throw Error(
      'Gaze missed at frame ' + worst!.frame + ' by ' + round(worst!.errorDeg) + ' degrees.',
    );
  return {
    controls,
    from,
    to,
    measured,
    ...(support ? { support } : {}),
    ...(window ? { ...window, peak, spineShare } : {}),
    worst: { frame: round(worst!.frame), errorDeg: round(worst!.errorDeg) },
  };
}

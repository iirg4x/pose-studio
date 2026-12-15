import { Matrix3, Quaternion, Vector3 } from 'three';
import type { Channel } from '../core/curves';
import { sample, type ControlId, type Pose, type Project } from '../core/model';
import { ballistic } from './centroidal';
import { orientation } from './contactGeometry';
import { keyControl } from './keys';
import { Observer, type Observation } from './motionObservations';
import type { Settings } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { directTrack, vec } from './worldTracks';

/** Discrete mass-weighted angular momentum between two consecutive poses.
 * The exact sagittal rotation to cancel that interval's spin is atan2(-H,I). */
export function intervalProducts(a: Observation, b: Observation) {
  let h = 0,
    inertia = 0;
  function add(u: Vector3, v: Vector3, mass: number) {
    h += mass * (u.y * v.z - u.z * v.y);
    inertia += mass * (u.y * v.y + u.z * v.z);
  }
  for (let i = 0; i < a.segments.length; i++) {
    const l = a.segments[i],
      r = b.segments[i];
    add(l.center.clone().sub(a.com), r.center.clone().sub(b.com), l.kg);
    add(l.radius, r.radius, l.kg);
    if (l.section && r.section) for (let j = 0; j < 2; j++) add(l.section[j], r.section[j], l.kg);
  }
  return { h, inertia };
}

export function intervalSpin(a: Observation, b: Observation) {
  const { h, inertia } = intervalProducts(a, b);
  return -Math.atan2(h, inertia);
}

interface Target {
  id: ControlId;
  f: number;
  pose: Pose;
}
const xAxis = new Vector3(1, 0, 0);

export function keySamples(
  clip: Clip,
  targets: Target[],
  substeps: number,
  channelsToWrite: 'position' | 'rotation' | 'both' = 'both',
) {
  const p = clip.project;
  const groups = new Map<ControlId, Set<Channel>>();
  const frames = new Map<ControlId, Set<number>>();
  for (const { id, f } of targets) {
    let grid = frames.get(id);
    if (!grid) {
      grid = new Set();
      frames.set(id, grid);
    }
    grid.add(f);
  }
  for (const [id, grid] of frames) {
    const dense =
      substeps > 2 &&
      grid.size === p.end * substeps + 1 &&
      [...grid].every((f) => Math.round(f * substeps) / substeps === f);
    directTrack(p, id, 0, p.end, false, dense ? substeps : 1);
  }
  for (const { id, f, pose } of targets) {
    const channels = keyControl(
      p,
      id,
      f,
      channelsToWrite === 'position'
        ? { p: pose.p }
        : channelsToWrite === 'rotation'
          ? { q: pose.q }
          : { p: pose.p, q: pose.q },
      'bezier',
    );
    groups.set(id, new Set(channels));
  }
  // For two samples per display frame the center constraints have an exact
  // editable representation on integer keys. Set endpoint slopes from the dense
  // samples, then distribute the small midpoint residual across both handles.
  if (substeps !== 2) return;
  for (const [id, channels] of groups)
    for (const ch of channels) {
      fitMidpoints(p, id, ch, 0, p.end);
    }
}

export function fitMidpoints(
  p: Project,
  id: ControlId,
  ch: Channel,
  from: number,
  to: number,
  values?: number[],
) {
  const curve = p.tracks[id].curves![ch]!;
  const dense = values
    ? new Map(values.map((v, i) => [from + i / 2, v]))
    : new Map(curve.keys.map((k) => [k.frame, k.value]));
  const keys = new Map(curve.keys.map((k) => [k.frame, k]));
  for (const k of curve.keys) {
    if (k.frame < from || k.frame >= to || !Number.isInteger(k.frame)) continue;
    const half = dense.get(k.frame + 0.5),
      next = keys.get(k.frame + 1);
    if (half === undefined || !next) continue;
    const left = (half - (dense.get(k.frame - 0.5) ?? 2 * k.value - half)) / 3;
    const right = (half - (dense.get(k.frame + 1.5) ?? 2 * next.value - half)) / 3;
    const error = (4 / 3) * (half - (k.value + next.value) / 2 - (3 / 8) * (left + right));
    k.handle = 'free';
    k.right = [1 / 3, left + error];
    next.handle = 'free';
    next.left = [-1 / 3, right + error];
  }
  if (!values)
    curve.keys = curve.keys.filter(
      (k) => k.frame < from || k.frame > to || Number.isInteger(k.frame),
    );
}

/** Closed chain jump. Solve the measured body's height, horizontal COM and
 * angular momentum together, with the ankle targets held in world space. */
export function solveJump(
  sampler: PoseSampler,
  clip: Clip,
  cfg: Settings,
  a: number,
  b: number,
  height: (f: number) => number,
) {
  const p = clip.project,
    s = Math.max(2, cfg.substeps),
    rig = sampler.rig;
  const observer = new Observer(sampler, clip, cfg);
  const targets: Target[] = [];
  const rest = orientation(rig.rest.get('pelvis')!.world);
  const inverse = orientation(rig.rest.get('root')!.world).invert();
  const floorZ = 0.038;
  function solve(f: number, prev?: Observation, spin = 0) {
    const base = sample(p.tracks.hips, f);
    const goalY = height(f);
    const input = (d: Vector3): Pose => {
      const v = new Vector3(0, d.x, d.y).applyQuaternion(inverse);
      const q = rest
        .clone()
        .invert()
        .multiply(new Quaternion().setFromAxisAngle(xAxis, d.z))
        .multiply(rest)
        .multiply(new Quaternion(...base.q));
      return { ...base, p: v.add(vec(base.p)).toArray(), q: q.normalize().toArray() };
    };
    const evaluate = (d: Vector3) => {
      const pose = input(d);
      const values = sampler.solve({ project: p, frame: f, drafts: { hips: pose } }, f);
      const row = observer.capture(f, values, false);
      return {
        pose,
        row,
        error: new Vector3(
          row.com.y - goalY,
          row.com.z - floorZ,
          prev ? intervalSpin(prev, row) + spin : d.z,
        ),
      };
    };
    const d = new Vector3();
    let result = evaluate(d);
    for (let j = 0; j < 8 && result.error.lengthSq() > 1e-19; j++) {
      const eps = 1e-5;
      const [u, v, w] = [0, 1, 2].map((i) => {
        const delta = d.clone().setComponent(i, d.getComponent(i) + eps);
        return evaluate(delta)
          .error.sub(result.error)
          .multiplyScalar(1 / eps);
      });
      const jacobian = new Matrix3().set(u.x, v.x, w.x, u.y, v.y, w.y, u.z, v.z, w.z);
      if (Math.abs(jacobian.determinant()) < 1e-8) break;
      const step = result.error.clone().applyMatrix3(jacobian.invert()).clampLength(0, 0.25);
      d.sub(step);
      result = evaluate(d);
    }
    if (result.error.length() > 1e-5 || d.length() > 1.4)
      throw Error(
        'This jump cannot be balanced at frame ' +
          f +
          '. Change the loading time, flight time or stance.',
      );
    targets.push({ id: 'hips', f, pose: result.pose });
    return result.row;
  }
  // Distribute a small sagittal moment over the loaded part of stance.
  // The moment vanishes at release and never asks an unloaded foot to pivot.
  function stance(edge: number, direction: number, frames: number) {
    const at = (i: number) => edge + (direction * i) / s;
    const weights = Array.from({ length: frames * s }, (_, i) => {
      const j = i + 1;
      return Math.max(
        0,
        cfg.gravityMps2 +
          (height(at(j + 1)) - 2 * height(at(j)) + height(at(j - 1))) * (p.fps * s) ** 2,
      );
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let running = 0;
    const rates = weights.map((w) => {
      const t = (running + w * 0.5) / total;
      running += w;
      return t * (1 - t);
    });
    const sum = rates.reduce((a, b) => a + b, 0);
    const seat = solve(edge);
    let prev = seat;
    const n = direction < 0 ? edge : p.end - edge;
    if (!(sum > 0)) throw Error('The requested stance has no loading interval.');
    for (let i = 1; i <= n * s; i++) prev = solve(at(i), prev, (0.078 * (rates[i - 1] ?? 0)) / sum);
    return seat;
  }
  const start = stance(a, -1, Math.min(a, Math.round(p.fps * 0.53)));
  const finish = stance(b, 1, Math.min(p.end - b, Math.round(p.fps * 0.58)));
  // Match the same constrained pelvis at launch and landing. The airborne
  // controls preserve full relative leg movement while the root carries COM.
  const first = targets[0].pose;
  for (let i = a * s + 1; i < b * s; i++) {
    const f = i / s;
    const old = sample(p.tracks.hips, f);
    targets.push({
      id: 'hips',
      f,
      pose: {
        ...old,
        p: [first.p[0], first.p[1] + old.p[1] - sample(p.tracks.hips, a).p[1], first.p[2]],
      },
    });
  }
  keySamples(clip, targets, s);
  const rows = Array.from({ length: (b - a) * s + 1 }, (_, i) => observer.read(a + i / s, false));
  const angles = [0];
  for (let i = 0; i + 1 < rows.length; i++)
    angles.push(angles.at(-1)! + intervalSpin(rows[i], rows[i + 1]));
  const flight: Target[] = rows.map((row, i) => {
    const u = i / (rows.length - 1),
      f = a + i / s;
    const angle = angles[i] - u * angles.at(-1)!;
    const r = new Quaternion().setFromAxisAngle(xAxis, angle);
    const old = sample(p.tracks.root, f);
    const offset = row.com.clone().sub(vec(old.p)).applyQuaternion(r);
    const target = ballistic(start.com, finish.com, (b - a) / p.fps, u, cfg.gravityMps2);
    return {
      id: 'root',
      f,
      pose: {
        ...old,
        p: target.sub(offset).toArray(),
        q: r.multiply(new Quaternion(...old.q)).toArray(),
      },
    };
  });
  keySamples(clip, flight, s);
}

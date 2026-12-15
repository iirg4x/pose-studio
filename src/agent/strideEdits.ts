import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { limbMode, sample, type ControlId, type Pose } from '../core/model';
import { keySamples } from './angularBalance';
import { flat, shoePose } from './bodyAuthoring';
import { reaction } from './centroidal';
import { orientation } from './contactGeometry';
import type { inspectGait } from './inspectGait';
import { keyControl } from './keys';
import { massTargets } from './massTargets';
import { demand } from './motionAudit';
import { Observer, sampleShoes } from './motionObservations';
import { sides, type Settings, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import type { RefineWalkOptions } from './refineWalk';
import { contactPhase } from './walkRhythm';
import { solveSupport } from './strideBalance';
import { directTrack, smooth, vec } from './worldTracks';

type Gait = ReturnType<typeof inspectGait>;
type Edit = { id: ControlId; f: number; pose: Pose };
const { clamp, degToRad, lerp } = MathUtils;
const tau = Math.PI * 2;
const neck = ['neck_01', 'neck_02', 'head'] as const;

function timing(steps: Gait['steps'], end: number, periodic: boolean) {
  const events = periodic
    ? [-end, 0, end].flatMap((offset) => steps.map((s) => ({ ...s, land: s.land + offset })))
    : steps;
  let k = 0;
  return (f: number) => {
    while (k + 2 < events.length && f >= events[k + 1].land) k++;
    const a = events[k];
    const { phase: u, span } = contactPhase(events, k, f);
    const phase = (a.side === 'r' ? 0 : 0.5) + u / 2;
    const edge = periodic
      ? 1
      : smooth(clamp((f - events[0].land) / (events[1].land - events[0].land), 0, 1)) *
        smooth(
          clamp((events.at(-1)!.land - f) / (events.at(-1)!.land - events.at(-2)!.land), 0, 1),
        );
    return { u, span, phase, edge, step: a };
  };
}

// Read the solved reference once. Every alternative starts with that same
// take, including its root path, contact timing and measured pressure path.
export function strideEdits(
  sampler: PoseSampler,
  original: Clip,
  cfg: Settings,
  gait: Gait,
  options: RefineWalkOptions,
) {
  const p = original.project,
    { end, fps } = p;
  const sub = Math.max(2, cfg.substeps);
  const periodic = !!p.loop?.enabled;
  const { rig } = sampler;
  const observer = new Observer(sampler, original, cfg);
  const at = timing(gait.steps, end, periodic);
  const headRest = orientation(rig.rest.get('head')!.world);
  const frames = Array.from({ length: sub * end + 1 }, (_, i) => {
    const f = i / sub;
    const root = sample(p.tracks.root, f);
    if (
      Math.hypot(...root.q.slice(0, 3)) > 1e-6 ||
      sides.some(
        (s) =>
          limbMode(p, ('leg_' + s) as 'leg_l' | 'leg_r', f) !== 'ik' ||
          limbMode(p, ('arm_' + s) as 'arm_l' | 'arm_r', f) !== 'fk',
      )
    ) {
      throw Error('Refining a walk needs a translating root, IK legs and FK arms throughout.');
    }
    const row = observer.read(f, false);
    const world = neck.map((id) => orientation(rig.bones.get(id)!.matrixWorld));
    const head = world[2].clone().multiply(headRest.clone().invert());
    const angles = new Euler().setFromQuaternion(head, 'YXZ');
    return { row, world, angles, f, root, ...at(f) };
  });
  const rows = frames.map((q) => q.row);
  const travel = periodic ? rows.at(-1)!.root.clone().sub(rows[0].root) : undefined;
  const pressure = rows.map((r, i) => {
    const load =
      demand(rows, i, sub * fps, cfg, periodic) ??
      reaction(rows[Math.max(0, i - 1)], r, rows[Math.min(rows.length - 1, i + 1)], sub * fps, cfg);
    if (!r.support.length || !load.cop) throw Error('No loaded support at frame ' + i / sub + '.');
    return load.cop;
  });
  const shoes = sampleShoes(sampler, original, cfg);
  const cues = gait.review.cues;
  const mean = (a: number[]) => a.reduce((s, n) => s + n, 0) / a.length;
  const statistic = (key: keyof Gait['review']['strides'][number]['values'], side?: Side) =>
    mean(
      gait.review.strides
        .filter((t) => !side || t.side === side)
        .flatMap((t) => t.values[key] ?? []),
    );
  const center = mean(frames.map((t) => t.angles.x));
  const gaze =
    options.gaze !== false &&
    cues.some((c) => c.metric === 'headNod' && c.direction === 'low') &&
    frames.every(
      ({ angles: a }) =>
        Math.abs(a.x) < degToRad(15) &&
        Math.abs(a.y) < degToRad(13) &&
        Math.abs(a.z) < degToRad(12),
    );
  const rise =
    options.rise !== false &&
    cues.some((c) => c.metric === 'verticalTravel' && c.direction === 'low')
      ? clamp((47 - statistic('verticalTravel')) / 1000, 0, 0.0128)
      : 0;
  const sway =
    options.rise !== false ? clamp((statistic('lateralTravel') - 33) / 790, 0, 0.018) : 0;
  const sourceAt = (f: number) => (periodic ? MathUtils.euclideanModulo(f, end) : clamp(f, 0, end));
  const armOffset = (side: Side) => {
    const peak = statistic('handPeak', side);
    const trail = statistic('handTrail', side);
    // Do not rephase a reach, a wave or another non-walking arm action.
    return options.arms !== false &&
      Math.abs(peak - 49) < 12 &&
      Math.abs(trail - 5) < 14 &&
      cues.some((c) => c.side === side && c.metric === 'handPeak')
      ? clamp((peak - 49) / 50, -0.105, 0.105)
      : 0;
  };
  const offsets = { l: armOffset('l'), r: armOffset('r') };
  const heels = new Set(
    options.roll === false
      ? []
      : cues.filter((c) => c.metric === 'heelLowering' && c.direction === 'low').map((c) => c.side),
  );
  function pitch(side: Side, f: number) {
    const shoe = shoes[side];
    const q = new Quaternion(...sample(p.tracks[side === 'l' ? 'foot_l' : 'foot_r'], f).q)
      .multiply(shoe.rest.clone().invert())
      .normalize();
    return (
      2 *
      Math.atan2(new Vector3(q.x, q.y, q.z).dot(shoe.right), q.w < 0 ? -q.w : q.w) *
      (q.w < 0 ? -1 : 1)
    );
  }

  return (candidate: Clip, strength: number, lowerBody: boolean) => {
    const changed = new Set<ControlId>();
    const rotations: Edit[] = [],
      feet: Edit[] = [];
    const relax = options.relaxHands === true;
    for (const s of sides) {
      const hand = s === 'l' ? 'hand_l' : 'hand_r';
      const grip = sample(p.tracks[hand], 0).grip;
      if (
        relax &&
        Math.max(...grip) > 0 &&
        frames.every(({ f }) =>
          sample(p.tracks[hand], f).grip.every(
            (v, i) => v >= 0 && v < 0.42 && Math.abs(v - grip[i]) < 1e-6,
          ),
        )
      ) {
        directTrack(candidate.project, hand, 0, end, true);
        for (const { f, edge, phase } of frames) {
          if (!Number.isInteger(f)) continue;
          const factor =
            1 -
            strength *
              edge *
              (0.43 + 0.085 * (s === 'l' ? 1 : -1) * Math.cos(tau * (phase - 0.07)));
          keyControl(
            candidate.project,
            hand,
            f,
            { grip: grip.map((v) => v * factor) as Pose['grip'] },
            'bezier',
          );
        }
        changed.add(hand);
      }
    }
    const samples = frames.map(({ row, world, root, f, u, span, phase, edge, step }, i) => {
      const weight = edge * strength;
      // Apply a small sagittal response across the neck chain in world
      // space. Preserve the original yaw, roll and average look direction.
      if (gaze) {
        const amplitude = 1.95 + (!options.favor ? 0 : step.side === options.favor ? 0.14 : -0.14);
        const angle = center - degToRad(amplitude) * Math.sin(tau * u);
        const delta = new Quaternion().setFromAxisAngle(
          new Vector3(1, 0, 0),
          weight * (angle - frames[i].angles.x),
        );
        neck.forEach((id, j) => {
          const pose = sample(p.tracks[id], f);
          const part = new Quaternion().slerp(delta, [0.34, 0.31, 0.35][j]);
          const q = new Quaternion(...pose.q)
            .multiply(world[j].clone().invert())
            .multiply(part)
            .multiply(world[j])
            .normalize();
          rotations.push({ id, f, pose: { ...pose, q: q.toArray() } });
        });
      }
      for (const s of sides) {
        if (!offsets[s] && !(options.arms !== false && options.favor)) continue;
        for (const joint of ['shoulder', 'upperarm', 'forearm', 'wrist']) {
          const id = (joint + '_' + s) as ControlId,
            track = p.tracks[id];
          const pose = sample(track, f);
          const wave = (s === 'r' ? 1 : -1) * Math.cos(tau * (phase - 0.03));
          // Advance the late front reversal, keeping time for the
          // trailing hand to finish its backward arc just after contact.
          const shift = offsets[s] * span * (0.06 - 0.91 * wave) * (joint === 'wrist' ? 0.85 : 1);
          const timing = new Quaternion(...sample(track, sourceAt(f + shift)).q);
          if (options.favor && joint === 'upperarm') {
            const opposite = new Quaternion(...sample(track, sourceAt(f + shift + span)).q);
            timing.slerp(opposite, s === options.favor ? -0.055 : 0.047);
          }
          const q = new Quaternion(...pose.q).slerp(timing, weight).normalize();
          rotations.push({ id, f, pose: { ...pose, q: q.toArray() } });
        }
      }
      if (lowerBody)
        for (const side of heels) {
          const id = side === 'l' ? 'foot_l' : 'foot_r';
          const pose = sample(p.tracks[id], f);
          const c = cfg.contacts!.find((t) => t.effector === id && t.from <= f && f <= t.to);
          if (c && step.side === side && u > 0 && u < 0.26 && weight > 0) {
            const v = u / 0.26;
            const arrival = pitch(side, sourceAt(step.land)),
              current = pitch(side, f);
            const target = arrival * (1 - v) ** 2 * (1 + 0.05 * v + 2.35 * v * v);
            if (arrival < degToRad(-5) && current <= 1e-5 && target < current) {
              const angle = lerp(current, target, weight);
              const goal = {
                ...flat(vec(c.target!)),
                roll: true,
                pitch: MathUtils.radToDeg(angle),
              };
              const { ankle, q } = shoePose(rig, shoes, side, goal);
              pose.p = ankle.sub(vec(root.p)).toArray();
              pose.q = q.toArray();
            }
          }
          // Leave a little room for terminal extension so the leg can
          // decelerate before the heel settles on its fixed mark.
          if (!c && step.side !== side && u > 0.78 && u < 1 && weight > 0) {
            const k = (u - 0.78) / 0.22;
            pose.p[2] -= weight * 0.0085 * 64 * k ** 3 * (1 - k) ** 3;
          }
          feet.push({ id, f, pose });
        }
      // Transfer weight after contact, then rise as the body passes
      // the foot. The second harmonic flattens peaks in normal force.
      const dip = lowerBody
        ? rise *
          weight *
          (0.104 + 0.468 * Math.cos(tau * (u - 0.164)) - 0.063 * Math.cos(tau * 2 * u))
        : 0;
      const goal = pressure[i].clone();
      goal.z -= lowerBody ? rise * weight * 0.55 : 0;
      if (lowerBody && rise) goal.x += weight * sway * Math.cos(tau * (phase - 0.31));
      return { goal, x: row.com.x, z: row.com.z, height: row.com.y - cfg.floorY - dip };
    });
    if (rotations.length) keySamples(candidate, rotations, sub, 'rotation');
    if (feet.length) keySamples(candidate, feet, sub);
    for (const { id } of rotations.concat(feet)) changed.add(id);
    if (changed.size || (lowerBody && rise)) {
      const fit = massTargets(sampler, candidate, cfg, sub);
      solveSupport(
        fit,
        samples,
        cfg,
        fps,
        sub,
        true,
        lowerBody ? () => samples.map((t) => t.height) : undefined,
        travel,
      );
      changed.add('hips');
    }
    return [...changed];
  };
}

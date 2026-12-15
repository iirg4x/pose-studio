import { keyCurveFromPose, sampleCurve, type Curve } from '../core/curves';
import { limbMode, sample, type Project } from '../core/model';
import { round } from './contactGeometry';
import { requireEditable } from './keys';
import type { PhysicalFailure } from './motionAudit';
import { requireDirectTrack } from './worldTracks';

// Estimate the local arc left by the two nearest keys on each side.
// A single inserted subframe can instead sample the original segment.
// Insufficient samples, long gaps or multiple low keys are ambiguous.
function recoverHeight(curve: Curve, index: number) {
  const { keys } = curve;
  if (index < 2 || index + 2 >= keys.length) return;
  const { frame: f, value } = keys[index];
  const [a, b, , c, d] = keys.slice(index - 2, index + 3);
  const span = Math.max(b.frame - a.frame, d.frame - c.frame);
  const near = (x: number) => Math.abs(x - span) < 1e-5;
  if (span > 1 || !near(b.frame - a.frame) || !near(d.frame - c.frame)) return;
  const outside = [a, b, c, d];
  if (outside.some((k) => k.interpolation === 'step')) return;
  let y = 0;
  if (near(c.frame - b.frame)) {
    y = sampleCurve({ ...curve, keys: keys.filter((_, j) => j !== index) }, f);
  } else if (near(f - b.frame) && near(c.frame - f)) {
    // Centre value of a cubic at -2,-1,+1,+2 on a uniform grid.
    y = (4 * (b.value + c.value) - a.value - d.value) / 6;
  } else return;
  // Position curves use centimetres. Pose values use metres.
  const raise = (y - value) / 100;
  if (raise > 0.006 && raise < 0.25) return { y: y / 100, raise };
}

/** Propose repairs only for isolated height dips in an airborne shoe.
 * The caller tries them on a copy and keeps them only after a clean
 * new whole-body audit. Never amend a support point or move a tread. */
export function repairStep(p: Project, failures: PhysicalFailure[]) {
  const model = p.physicalModel;
  const changes: {
    id: 'foot_l' | 'foot_r';
    control: 'foot_l' | 'foot_r';
    rule: string;
    frame: number;
    frames: number[];
    raiseMm: number;
  }[] = [];
  if (
    !model?.staircase ||
    p.mirrorLinks ||
    p.ikReference ||
    p.referencePose ||
    p.loop?.enabled ||
    failures.some((f) => f.rule === 'obstaclePlacement')
  )
    return changes;
  for (const issue of failures) {
    const id = issue.bone;
    if (
      issue.rule !== 'obstacleClearance' ||
      !issue.other?.startsWith('obstacle:tread-') ||
      (id !== 'foot_l' && id !== 'foot_r')
    )
      continue;
    const plants = model.contacts!.filter((c) => c.effector === id);
    const lift = plants.filter((c) => c.to < issue.from).at(-1)?.to;
    const land = plants.find((c) => c.from > issue.to)?.from;
    if (
      lift === undefined ||
      land === undefined ||
      plants.some((c) => c.to >= issue.from && c.from <= issue.to)
    )
      continue;
    const track = requireDirectTrack(p, id);
    const curve = track.curves?.py;
    if (!curve) continue;
    const suspects = curve.keys.flatMap((k, i) => {
      if (
        k.frame < issue.from - 1e-5 ||
        k.frame > issue.to + 1e-5 ||
        curve.keys[i - 2]?.frame < lift ||
        curve.keys[i + 2]?.frame > land
      )
        return [];
      const fit = recoverHeight(curve, i);
      return fit ? [{ f: k.frame, ...fit }] : [];
    });
    if (suspects.length !== 1) continue;
    const { f, y, raise } = suspects[0];
    if (limbMode(p, id === 'foot_l' ? 'leg_l' : 'leg_r', f) !== 'ik') continue;
    requireEditable(p, id, f);
    const pose = sample(track, f);
    pose.p[1] = y;
    keyCurveFromPose(track, f, pose, ['py']);
    changes.push({
      id,
      control: id,
      rule: issue.rule,
      frame: issue.frame,
      frames: [f],
      raiseMm: round(1000 * raise),
    });
  }
  return changes;
}

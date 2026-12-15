import { bendIds, bendRule } from '../core/bendRules';
import { activeAnimationLayer } from '../core/layers';
import { clone, sample, type ControlId } from '../core/model';
import { repairStep } from './repairStep';
import { repairLever } from './repairLever';
import { doorIds } from './doorMotion';
import { repairPress } from './repairPress';
import { caseGrip } from './carry';
import { caseProps } from './caseAsset';
import { keyControl } from './keys';
import { trackFrames } from '../core/timelineKeys';
import { bendFailure, keyBend } from './bends';
import { correctBone } from './correctBone';
import { effectiveLimits, inspectBone } from './physics';
import { clipFrames, type PoseSampler, type Clip } from './poseSampler';
import { inspectMotionTiming } from './armTiming';
import type { MotionProfile } from './boneTiming';
import { motionAudit } from './motionAudit';
import type { PhysicalFailure } from './motionAudit';
import type { PhysicalModel } from './physicalModel';

type Failure =
  | PhysicalFailure
  | NonNullable<ReturnType<typeof bendFailure>>
  | ReturnType<typeof inspectBone>['failures'][number]
  // Timing uses a value and unit. Angle-only fields are absent.
  | (ReturnType<typeof inspectMotionTiming>['failures'][number] & {
      measuredDeg?: never;
      excessDeg?: never;
    });

export function validateMotion(
  sampler: PoseSampler,
  clip: Clip,
  frame?: number,
  motion?: MotionProfile,
  audit?: { model: PhysicalModel; trace?: boolean; onSample?: (frame: number) => void },
) {
  if (frame !== undefined && motion !== undefined)
    throw Error('Timing needs a whole clip, omit frame.');
  const p = clip.project;
  const model = frame === undefined ? (audit?.model ?? p.physicalModel) : undefined;
  const frames = clipFrames(clip, frame);
  const checks = bendIds
    .map((id) => ({ id, ...bendRule(id, p.bendRules) }))
    .filter((r) => r.enabled);
  const bones = Object.entries(effectiveLimits(sampler.rig, p)).filter(([, l]) => l.enabled);
  const failures: Failure[] = [];
  const inspectSolved = (at: number) => {
    audit?.onSample?.(at);
    for (const rule of checks) {
      const issue = bendFailure(sampler.measure(p, at, rule.id), rule);
      if (issue) failures.push(issue);
    }
    for (const [bone, limit] of bones) {
      const measured = inspectBone(sampler.rig, p, at, bone, limit);
      failures.push(...measured.failures);
    }
  };
  const physics =
    model !== undefined
      ? motionAudit(sampler, clip, model, audit?.trace, inspectSolved)
      : undefined;
  if (!physics)
    for (const at of frames) {
      sampler.solve(clip, at);
      inspectSolved(at);
    }
  const profile = motion === undefined ? p.motionProfile : motion;
  const timing =
    frame === undefined && profile !== undefined
      ? inspectMotionTiming(sampler, clip, profile)
      : undefined;
  if (timing) failures.push(...timing.failures);
  if (physics) failures.push(...physics.failures);
  return {
    ...(physics ? { physics } : {}),
    ...(timing ? { timing } : {}),
    ok: !failures.length,
    scope: frame === undefined ? 'clip' : 'pose',
    start: frames[0],
    end: frames.at(-1)!,
    framesChecked: physics?.samplesChecked ?? frames.length,
    bonesChecked: bones.length,
    checks,
    failures,
  };
}

function restoreCaseGrip(p: Clip['project'], failure: PhysicalFailure) {
  const id = failure.bone;
  if (
    (id !== 'hand_l' && id !== 'hand_r') ||
    p.layers?.length ||
    p.bodyBase ||
    p.mirrorLinks ||
    !caseProps(p).some((q) => q.id === failure.other && q.id.endsWith(id.slice(-2)))
  )
    throw Error(failure.remedy);
  // Only restore existing grip keys on the generated, continuously held
  // case. A prop moved away from the hand needs its own placement edit.
  const track = p.tracks[id];
  const frames = trackFrames(track).filter(
    (f) =>
      f >= failure.from &&
      f <= failure.to &&
      sample(track, f).grip.some((v, i) => Math.abs(v - caseGrip[i]) > 1e-6),
  );
  if (!frames.length) throw Error(failure.remedy);
  const original = clone(track);
  try {
    for (const f of frames) keyControl(p, id, f, { grip: caseGrip.slice() }, 'bezier');
  } catch (error) {
    p.tracks[id] = original;
    throw error;
  }
  return { id, control: id, frame: failure.frame, frames, rule: failure.rule };
}

/** Repair authored extremes first to avoid baking entire intervals. Recheck
 * after each pass because IK, parent changes and curve handles can move other samples. */
export function fixMotion(sampler: PoseSampler, clip: Clip, frame?: number) {
  const p = clip.project,
    layer = activeAnimationLayer(p);
  const before = validateMotion(sampler, clip, frame);
  const changes: (
    | ReturnType<typeof keyBend>
    | NonNullable<ReturnType<typeof correctBone>>
    | ReturnType<typeof restoreCaseGrip>
    | ReturnType<typeof repairStep>[number]
    | ReturnType<typeof repairLever>[number]
    | ReturnType<typeof repairPress>[number]
  )[] = [];
  const blocked = new Map<string, { id: string; frame: number; reason: string }>();
  const token = (f: Failure) =>
    (f.kind === 'timing' || f.kind === 'physical' ? f.kind + ':' : '') + f.id + ':' + f.frame;
  const attempt = (f: Failure) => {
    const { id, frame: at } = f;
    try {
      if (frame === undefined && (layer?.kind === 'pose' || layer?.static))
        throw Error('Choose an animated layer to correct a clip.');
      if (f.kind === 'timing')
        throw Error('Adjust the driving keys across the stroke and check the full clip again.');
      if (f.kind === 'physical') {
        if (
          f.other === doorIds.handle &&
          ['doorGrip', 'handSlip', 'leverPenetration'].includes(f.rule)
        ) {
          if (before.physics?.failures.some((q) => q.rule === 'doorPlacement'))
            throw Error('Restore the visible door and lever before repairing the hand.');
          changes.push(...repairLever(sampler, clip, f));
          return;
        }
        if (f.rule === 'handSlip') {
          // A misplaced panel can make an innocent wrist look wrong.
          // Leave the body intact until the mechanical reference is sound.
          const panel = before.physics?.presses?.find((pad) => pad.body === f.bone);
          if (panel && panel.maxPlacementErrorMm > 1e-4)
            throw Error('Restore the button alignment before fitting the fingertip.');
          changes.push(...repairPress(sampler, clip, f));
          return;
        }
        if (f.rule !== 'openGrip') throw Error(f.remedy);
        changes.push(restoreCaseGrip(p, f));
        return;
      }
      if (f.kind === 'bone') {
        const change = correctBone(sampler, clip, at, f.bone);
        if (change) changes.push(change);
      } else {
        sampler.solve(clip, at);
        const bend = f.id;
        const current = bendFailure(sampler.measure(p, at, bend), bendRule(bend, p.bendRules));
        if (!current) return;
        if (current.limitDeg === null) throw Error('A limb segment has zero or invalid length.');
        changes.push(keyBend(sampler, clip, at, bend, current.limitDeg));
      }
    } catch (error) {
      blocked.set(token(f), { id, frame: at, reason: (error as Error).message });
    }
  };
  let after = before;
  // One sunken foot key can create multiple apparent knee and pressure
  // faults. Try the cause first, on a copy, before adjusting any joints.
  if (
    before.physics?.staircase &&
    before.physics.failures.some((f) => f.rule === 'obstacleClearance')
  ) {
    const trial = clone(clip);
    let steps: ReturnType<typeof repairStep> = [];
    try {
      steps = repairStep(trial.project, before.physics.failures);
    } catch (error) {
      for (const f of before.physics.failures)
        if (f.rule === 'obstacleClearance')
          blocked.set(token(f), { id: f.id, frame: f.frame, reason: (error as Error).message });
    }
    if (steps.length) {
      const checked = validateMotion(sampler, trial);
      if (checked.ok && checked.physics?.coverage.complete) {
        for (const { id } of steps) p.tracks[id] = trial.project.tracks[id];
        changes.push(...steps);
        after = checked;
      }
    }
  }
  const authored = new Map<ControlId, Set<number>>();
  for (let pass = frame === undefined ? 0 : 1; pass <= 3 && !after.ok; pass++) {
    const count = changes.length,
      tried = new Set<string>();
    for (const issue of after.failures) {
      const key = token(issue);
      if (tried.has(key) || blocked.has(key)) continue;
      tried.add(key);
      if (issue.kind === 'timing' || issue.kind === 'physical') {
        attempt(issue);
        continue;
      }
      const id = issue.control;
      if (pass === 0 && id) {
        if (!authored.has(id)) authored.set(id, new Set(trackFrames(p.tracks[id])));
        if (!authored.get(id)!.has(issue.frame)) continue;
      }
      attempt(issue);
    }
    if (changes.length !== count) after = validateMotion(sampler, clip, frame);
    else if (pass > 0) break;
  }
  const outstanding = new Set(after.failures.map(token));
  for (const f of after.failures) {
    if (!blocked.has(token(f)))
      blocked.set(token(f), {
        id: f.id,
        frame: f.frame,
        reason: 'Another constraint or an intervening curve still affects this sample.',
      });
  }
  return {
    ok: after.ok,
    before,
    changes,
    blocked: [...blocked].filter(([k]) => outstanding.has(k)).map(([, v]) => v),
    after,
  };
}

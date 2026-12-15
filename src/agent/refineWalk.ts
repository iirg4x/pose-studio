import { clone, type ControlId } from '../core/model';
import { inspectGait } from './inspectGait';
import { physicalSettings, range, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { strideEdits } from './strideEdits';
import { validateMotion } from './validation';

export interface RefineWalkOptions {
  strength?: number;
  favor?: Side;
  gaze?: boolean;
  arms?: boolean;
  roll?: boolean;
  rise?: boolean;
  relaxHands?: boolean;
}

type Attempt = {
  strength: number;
  lowerBody: boolean;
  reason: string;
  departure?: number | null;
  failures?: ReturnType<typeof validateMotion>['failures'];
  unresolved?: number;
  infeasible?: number;
};

export function refineWalk(sampler: PoseSampler, clip: Clip, options: RefineWalkOptions) {
  const {
    strength = 1,
    favor,
    gaze = true,
    arms = true,
    roll = true,
    rise = true,
    relaxHands = false,
  } = options;
  range(strength, 'walk refinement strength', 0, 1);
  if (
    (favor !== undefined && favor !== 'l' && favor !== 'r') ||
    [gaze, arms, roll, rise, relaxHands].some((x) => typeof x !== 'boolean')
  )
    throw Error('Use l or r for favor and booleans for walk refinement channels.');
  const p = clip.project;
  const cfg = physicalSettings(sampler, clip, p.physicalModel ?? {});
  if (
    !cfg.contacts?.length ||
    cfg.contacts.some((c) => c.patch !== 'roll' || !c.target || c.yawDeg || c.relativeTo) ||
    cfg.groundVelocity.some(Boolean) ||
    cfg.payloads.length ||
    cfg.loads.length ||
    cfg.air.windKeys?.length ||
    p.motionRig ||
    p.ikReference ||
    p.mirrorLinks ||
    p.referencePose ||
    (p.loop?.enabled && (p.loop.start !== 0 || p.loop.end !== p.end))
  )
    throw Error(
      'Refine an unloaded, straight base walk with fixed rolling footprints and a still floor.',
    );
  const inspect = (take: Clip) =>
    validateMotion(sampler, take, undefined, undefined, {
      model: take.project.physicalModel ?? {},
    });
  const before = inspect(clip);
  const original = inspectGait(sampler, clip);
  const reviewBefore = original.review;
  const attempts: Attempt[] = [];
  const keep = (reason: string) => ({
    before,
    after: before,
    reviewBefore,
    reviewAfter: reviewBefore,
    attempts,
    controls: [] as ControlId[],
    reason,
  });
  if (!before.ok) return keep('Resolve the existing validation failures before refining style.');
  if (!strength) return keep('No changes requested.');
  if (original.steps.some((s) => s.obstacles?.length))
    return keep(
      'Preserved intentional obstacle clearance. Refine the crossing marks and swing instead.',
    );
  if (reviewBefore.meanDeparture === null)
    return keep('Need a complete, alternating stride for review.');
  if (!reviewBefore.cues.length) return keep('No motion outside the walking reference bands.');
  if (
    original.steps.some(
      (s, i, a) =>
        (i > 0 && a[i - 1].side === s.side) || s.stepLengthM === null || s.stepLengthM < -0.01,
    )
  )
    return keep('No consistent alternating, forward walk.');
  const edit = strideEdits(sampler, clip, cfg, original, options);
  const lower =
    (rise &&
      reviewBefore.cues.some((c) => c.metric === 'verticalTravel' && c.direction === 'low')) ||
    (roll && reviewBefore.cues.some((c) => c.metric === 'heelLowering' && c.direction === 'low'));
  const passes = lower
    ? ([
        [strength, true],
        [strength * 0.62, true],
        // A full rise can use up the last few millimetres of knee
        // reserve. Check a smaller change before giving up on the legs.
        [strength * 0.3, true],
        [strength, false],
      ] as const)
    : ([[strength, false]] as const);
  for (const [gain, lowerBody] of passes) {
    const candidate = { ...clip, project: clone(p) };
    const attempt: Attempt = { strength: gain, lowerBody, reason: 'not attempted' };
    attempts.push(attempt);
    try {
      const controls = edit(candidate, gain, lowerBody);
      if (!controls.length) {
        attempt.reason = 'No applicable edits.';
        continue;
      }
      const after = inspect(candidate);
      const { distributionCounts: d, effortSamples, dynamicSamples } = after.physics!;
      attempt.unresolved = d.unresolved;
      attempt.infeasible = d.infeasible;
      if (!after.ok || d.infeasible || d.unresolved || effortSamples < dynamicSamples) {
        attempt.reason = 'Failed validation or incomplete force and moment coverage.';
        attempt.failures = after.failures.slice(0, 10);
        continue;
      }
      const updated = inspectGait(sampler, candidate);
      const reviewAfter = updated.review;
      const extraBend = reviewAfter.strides.some(({ values: b }, i) => {
        const a = reviewBefore.strides[i]?.values;
        // Improvement elsewhere cannot pay for a newly crouched stance.
        return (
          !a ||
          (['strikeBend', 'supportBend'] as const).some(
            (k) => b[k]! > Math.max(a[k]!, k === 'strikeBend' ? 10.7 : 14.2) + 2.5,
          )
        );
      });
      if (extraBend) {
        attempt.reason = 'Excess knee bend at strike or during support.';
        continue;
      }
      attempt.departure = reviewAfter.meanDeparture;
      if (
        reviewAfter.meanDeparture === null ||
        reviewAfter.strides.length !== reviewBefore.strides.length ||
        reviewAfter.meanDeparture >= reviewBefore.meanDeparture - 1e-5 ||
        updated.findings.some(
          (f) => !original.findings.some((a) => a.side === f.side && a.cue === f.cue),
        )
      ) {
        attempt.reason = 'No clear improvement on the same strides.';
        continue;
      }
      clip.project = candidate.project;
      attempt.reason = 'accepted';
      return {
        before,
        after,
        reviewBefore,
        reviewAfter,
        attempts,
        controls,
        reason: attempt.reason,
      };
    } catch (err) {
      attempt.reason = (err as Error).message;
    }
  }
  return keep('No safe improvement found. The source keys are unchanged.');
}

import { gaitSamples, inspectGait } from './inspectGait';
import type { Clip, PoseSampler } from './poseSampler';
import { validateMotion } from './validation';

type Check = ReturnType<typeof validateMotion>;

// One transaction may ask for walk, gait, a full trace and a second
// validation. Share only an adjacent, read-only run with the *same*
// physical model. No data persists across commands that can edit a pose.
export function batchChecks(sampler: PoseSampler, clip: Clip, operations: unknown[]) {
  let through = -1;
  let full: Check | undefined;
  let gait: ReturnType<typeof gaitSamples> | undefined;
  let summary: ReturnType<typeof inspectGait> | undefined;
  function scan(index: number, forcePhysics: boolean, trace: boolean, includeGait: boolean) {
    if (index <= through) return;
    through = index;
    full = undefined;
    summary = undefined;
    gait = undefined;
    const saved = clip.project.physicalModel;
    if (!saved && !forcePhysics) return;
    for (let i = index + 1; i < operations.length; i++) {
      const op = operations[i] as {
        op?: unknown;
        frame?: unknown;
        motion?: unknown;
        trace?: unknown;
      } | null;
      if (op?.op === 'gait') includeGait = true;
      else if (op?.op === 'audit') trace ||= op.trace === true;
      else if (op?.op !== 'validate' || !saved || op.frame !== undefined || op.motion !== undefined)
        break;
      through = i;
    }
    if (includeGait) gait = gaitSamples(sampler, clip);
    full = validateMotion(sampler, clip, undefined, undefined, {
      model: saved ?? {},
      trace,
      onSample: gait?.capture,
    });
  }
  function check(index: number, forcePhysics = false, trace = false) {
    scan(index, forcePhysics, trace, false);
    if (!full) return validateMotion(sampler, clip);
    // Traces are opt-in even if another result in this job needs one.
    if (!trace && full.physics?.samples) {
      const { samples: _, ...physics } = full.physics;
      return { ...full, physics };
    }
    return full;
  }
  function inspect(index: number) {
    if (index > through) {
      const next = operations[index + 1] as { op?: unknown; trace?: unknown } | null;
      // With no saved contacts, preserve the gait-specific error. In all
      // other cases a following audit may supply the same rig observations.
      if (
        next?.op === 'audit' &&
        clip.project.physicalModel?.contacts?.length &&
        clip.project.editing === 'body'
      )
        scan(index, true, next.trace === true, true);
      else return inspectGait(sampler, clip);
    }
    return (summary ??= inspectGait(sampler, clip, gait));
  }
  return { check, inspect };
}

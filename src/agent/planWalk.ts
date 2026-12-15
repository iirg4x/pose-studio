import { round } from './contactGeometry';
import type { WalkOptions } from './footsteps';
import { footfalls, visibleSteps } from './overgroundFeet';
import { StepCountError } from './walkRhythm';
import { range } from './physicalModel';
import { restTiming } from './walkRest';

export type PlanWalkOptions = Pick<
  WalkOptions,
  | 'distance'
  | 'lead'
  | 'cycle'
  | 'stanceWidth'
  | 'clearance'
  | 'rhythm'
  | 'turn'
  | 'carry'
  | 'rest'
  | 'stepOver'
> & { steps?: number };

/** A cheap preview of the actual marks, including the time spent starting
 * and stopping. Never initialize the rig or replace keys in a planning job. */
export function planWalk(options: PlanWalkOptions, fps: number, end: number, floor: number) {
  const {
    cycle = false,
    steps,
    lead = 'l',
    distance,
    clearance,
    stanceWidth,
    rhythm = {},
    turn,
    carry,
    rest,
    stepOver,
  } = options;
  if (typeof cycle !== 'boolean') throw Error('cycle must be boolean.');
  if (fps < 20) throw Error('Use at least 20 fps for an overground walk.');
  if (distance === undefined) throw Error('Supply the forward distance in metres.');
  range(distance, 'distance', 0.2, 64);
  const moving = restTiming(rest, cycle, fps, end)?.walkFrames ?? end;
  const fixed = steps === undefined && Array.isArray(rhythm?.pace) ? rhythm.pace.length : steps;
  const min = cycle ? 2 : 3;
  if (
    fixed !== undefined &&
    (!Number.isInteger(fixed) || fixed < min || fixed > 80 || (cycle && fixed % 2 !== 0))
  )
    throw Error(
      'Choose an integer step count from ' +
        min +
        ' to 80' +
        (cycle ? ' with an even count for a cycle.' : '.'),
    );
  // Rank before building a route. A longer step usually accompanies a
  // shorter duration. Penalize extremes of each independently.
  function cost(n: number) {
    const length = distance! / (cycle ? n : n - 1.4),
      seconds = moving / fps / (cycle ? n : n + 1.72);
    return (Math.log(length / 0.69) / 0.11) ** 2 + (Math.log(seconds / 0.54) / 0.13) ** 2;
  }
  const counts =
    fixed !== undefined
      ? [fixed]
      : Array.from({ length: 81 - min }, (_, i) => i + min)
          .filter((n) => !cycle || n % 2 === 0)
          .sort((a, b) => cost(a) - cost(b));
  let first: StepCountError | undefined;
  for (const n of counts) {
    const operation = {
      op: 'walk' as const,
      drive: 'overground' as const,
      cycle,
      steps: n,
      lead,
      distance,
      ...(clearance === undefined ? {} : { clearance }),
      ...(stanceWidth === undefined ? {} : { stanceWidth }),
      rhythm,
      ...(turn === undefined ? {} : { turn }),
      ...(carry === undefined ? {} : { carry }),
      ...(rest === undefined ? {} : { rest }),
      ...(stepOver === undefined ? {} : { stepOver }),
    };
    let route;
    try {
      route = footfalls(operation, fps, end, floor);
    } catch (error) {
      if (fixed !== undefined || !(error instanceof StepCountError)) throw error;
      first ??= error;
      continue;
    }
    return {
      operation,
      fps,
      end,
      seconds: round(end / fps),
      travelM: distance,
      ...(route.rest ? { rest: route.rest } : {}),
      ...(route.crossing ? { crossing: route.crossing } : {}),
      ...(route.curve
        ? { displacement: route.curve.center(distance).toArray(), endYawDeg: route.curve.yawDeg }
        : {}),
      stepLengthM: round(route.nominal),
      stepsPerMinute: round((60 * fps) / route.duration),
      cruiseMps: round((route.nominal * fps) / route.duration),
      steps: visibleSteps(route, end),
    };
  }
  throw Error(
    'Cannot plan this distance and duration. ' + (first?.message ?? 'Use a different step count.'),
  );
}

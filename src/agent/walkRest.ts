import { MathUtils } from 'three';
import type { Staging } from './bodyAuthoring';
import { range, shape, sides, type Side } from './physicalModel';
import type { Route } from './overgroundFeet';
import { smooth } from './worldTracks';

/** Deliberate time on both feet, included in the duration of a finite take. */
export interface WalkingRest {
  beforeSeconds?: number;
  afterSeconds?: number;
  /** Signed along the final heading, with the selected support foot forward. */
  staggerM?: number;
  finishOn?: Side;
}
export const restBounds = { staggerM: [0, 0.24], finishOn: sides, cycle: false } as const;

export function restTiming(
  rest: WalkingRest | undefined,
  cycle: boolean,
  fps: number,
  end: number,
) {
  if (rest === undefined) return undefined;
  if (cycle) throw Error('A walking cycle cannot have standing time. Use a finite take for rest.');
  shape(rest, ['beforeSeconds', 'afterSeconds', 'staggerM', 'finishOn']);
  const { beforeSeconds = 0, afterSeconds = 0, staggerM = 0.14, finishOn } = rest;
  range(staggerM, 'rest.staggerM', ...restBounds.staggerM);
  if (finishOn !== undefined && !sides.includes(finishOn))
    throw Error('Choose l or r for rest.finishOn.');
  const frames = (t: number, name: string) => {
    range(t, 'rest.' + name, 0, end / fps);
    const n = Math.round(t * fps);
    if (t && !n) throw Error('Allow at least one frame for rest.' + name + '.');
    return n;
  };
  const beforeFrames = frames(beforeSeconds, 'beforeSeconds');
  const afterFrames = frames(afterSeconds, 'afterSeconds');
  const walkFrames = end - beforeFrames - afterFrames;
  if (walkFrames <= 0) throw Error('Leave time for the steps between the two rests.');
  return { beforeFrames, afterFrames, walkFrames, staggerM, finishOn };
}

const gate = (x: number) => smooth(MathUtils.clamp(x, 0, 1));
const sign = (side: Side) => (side === 'l' ? 1 : -1);

// Style targets for the standing intervals. Generate these before solving
// leg reach, centre of mass, pressure and joint lag. Keep both shoes pinned.
export function standingPosture(route: Route, rows: Staging[]) {
  const { rest, steps, fps, duration } = route;
  if (!rest) return;
  const first = steps[0],
    last = steps.at(-1)!,
    braking = steps.at(-2)!;
  const loadIn = sign(rest.startOn),
    loadOut = sign(rest.finishOn);
  const span = rest.staggerM / 0.14;
  for (const [i, r] of rows.entries()) {
    const start = (i - rest.beforeFrames) / (first.land - rest.beforeFrames);
    const stop = (i - braking.land) / (last.land - braking.land + 0.69 * duration);
    const wait = 1 - gate(start);
    const stand = gate(stop);
    const prepare = Math.sin(Math.PI * gate((start + 0.12) / 0.83)) ** 2;
    const seconds = (i - last.land) / fps;
    // The weight settles first. The upper body and hands continue, reverse
    // and come to rest with different natural periods.
    const elapsed = Math.max(0, seconds + 0.15);
    const tail = (hz: number, decay: number) =>
      gate(elapsed / 0.19) * Math.exp(-decay * elapsed) * Math.sin(2 * Math.PI * hz * elapsed);
    const drift = wait * Math.sin((i / fps) * 1.85 - 0.4) + stand * Math.sin(seconds * 1.85 + 0.75);
    const initiation = route.rhythm?.startFromRest ?? 0;
    const bias = (1 - 0.9 * initiation) * wait * loadIn + stand * loadOut;
    const turn = span * (MathUtils.lerp(0.58, 0.15, initiation) * wait * loadIn + stand * loadOut);
    r.hipYaw -= 3.35 * turn;
    r.hipBank += 2.1 * bias - 0.8 * loadIn * prepare;
    r.lean += 0.83 * prepare - 0.55 * (wait + stand) + 0.38 * drift + 1.85 * tail(1.22, 3.9);
    r.yaw += 2.25 * turn + 2.8 * sign(last.side) * tail(1.13, 3.5);
    r.bank -= 1.15 * bias + 0.65 * loadIn * prepare;
    for (const side of sides) {
      const d = sign(side);
      const follow = d * sign(last.side) * tail(1.01, 3.1);
      r.swing[side] += d * (2.8 * bias + 0.4 * loadIn * prepare) + 9 * follow;
      r.bend[side] += d * 4.1 * bias - (wait + stand) * 2.3 - 2.25 * follow;
      r.wrist![side] += d * 2.2 * bias - d * sign(last.side) * 5 * tail(0.93, 3.45);
      r.spread![side] += 0.26 * drift + d * 0.68 * bias;
      r.handGrip![side] += 0.045 * d * bias + 0.017 * drift;
    }
  }
}

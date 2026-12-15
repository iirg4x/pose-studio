import { MathUtils, Vector3 } from 'three';
import type { Staging } from './bodyAuthoring';
import { jointResponse } from './physics';
import { StepCountError, overgroundRanges } from './walkRhythm';
import { smooth } from './worldTracks';
import { range, shape } from './physicalModel';

export interface WalkingTurn {
  /** Signed angle about world +Y. Positive turns left from +Z. */
  yawDeg: number;
  fromM?: number;
  toM?: number;
}

const { clamp, degToRad } = MathUtils;
export const tangent = (degrees: number) =>
  new Vector3(Math.sin(degToRad(degrees)), 0, Math.cos(degToRad(degrees)));
export const leftOf = (degrees: number) =>
  new Vector3(Math.cos(degToRad(degrees)), 0, -Math.sin(degToRad(degrees)));

// Parameterize by floor distance. The integrated smoothstep ramps make
// heading and its first two derivatives continuous at entry and exit.
// Use a world path before fitting any contacts, so the support and mass
// solve sees the actual lateral acceleration throughout the bend.
export function walkCurve(spec: WalkingTurn, total: number, stepLength: number) {
  shape(spec, ['yawDeg', 'fromM', 'toM']);
  const { yawDeg, fromM = 0, toM = total } = spec;
  range(yawDeg, 'turn.yawDeg', ...overgroundRanges.turn.yawDeg);
  range(fromM, 'turn.fromM', 0, total);
  range(toM, 'turn.toM', 0, total);
  if (!(toM > fromM) || !yawDeg)
    throw Error('Give a nonzero turn and an increasing distance interval.');
  const width = 0.2;
  const scale = yawDeg / (1 - width);
  const peak = degToRad(scale) / (toM - fromM);
  if (Math.abs(peak) * stepLength > overgroundRanges.turn.maxRadPerStep)
    throw new StepCountError(
      'Spread the turn over more distance or use more steps so consecutive feet can plant along the bend.',
    );
  const ease = (u: number) =>
    u < width ? width * (u / width) ** 3 * (1 - u / (2 * width)) : u - 0.5 * width;
  function angle(s: number) {
    if (s <= fromM) return 0;
    if (s >= toM) return yawDeg;
    const u = (s - fromM) / (toM - fromM);
    return u < 0.5 ? scale * ease(u) : yawDeg - scale * ease(1 - u);
  }
  function curvature(s: number) {
    const u = clamp(Math.min(s - fromM, toM - s) / ((toM - fromM) * width), 0, 1);
    return peak * u * u * (3 - 2 * u);
  }
  const count = Math.ceil(total / 0.025),
    ds = total / count;
  const samples = [new Vector3()];
  const dir = (s: number) => tangent(angle(s));
  const add = (q: Vector3, s: number, d: number) =>
    q
      .clone()
      .addScaledVector(dir(s), d / 6)
      .addScaledVector(dir(s + d / 2), (4 * d) / 6)
      .addScaledVector(dir(s + d), d / 6);
  for (let i = 0; i < count; i++) samples.push(add(samples[i], i * ds, ds));
  function center(s: number) {
    if (s <= 0) return new Vector3(0, 0, s);
    if (s >= total) return samples[count].clone().addScaledVector(dir(total), s - total);
    const i = Math.min(count - 1, Math.floor(s / ds));
    return add(samples[i], i * ds, s - i * ds);
  }
  function mark(s: number, lateral: number, floor: number) {
    return center(s)
      .addScaledVector(dir(s), 0.072)
      .addScaledVector(leftOf(angle(s)), lateral)
      .setY(floor);
  }
  function project(point: Vector3) {
    let min = Infinity,
      at = 0;
    for (let k = 0; k <= count; k += 8) {
      const d = point.distanceToSquared(samples[k]);
      if (d < min) {
        min = d;
        at = k * ds;
      }
    }
    for (let i = 0; i < 5; i++) {
      const delta = point.clone().sub(center(at));
      const forward = dir(at),
        side = leftOf(angle(at));
      const step = delta.dot(forward) / Math.max(0.4, 1 - curvature(at) * delta.dot(side));
      at = clamp(at + step, 0, total);
      if (Math.abs(step) < 1e-7) break;
    }
    return at;
  }
  return { angle, curvature, center, dir, mark, project, fromM, toM, yawDeg, peakRadM: peak };
}

export type WalkCurve = ReturnType<typeof walkCurve>;

export function orientWalk(
  curve: WalkCurve,
  rows: Staging[],
  travel: number,
  fps: number,
  gravity: number,
) {
  const end = rows.length - 1;
  const raw = rows.map((q) => curve.project(q.pelvis));
  // Normalize the bone's initial offset before evaluating heading. A
  // turn starting at the origin must begin exactly at the bind heading.
  const stations: number[] = [];
  for (let i = 0; i <= end; i++) {
    const station = raw[i] - raw[0] + smooth(i / end) * (travel - raw[end] + raw[0]);
    stations.push(clamp(station, stations[i - 1] ?? 0, travel));
  }
  stations[0] = 0;
  stations[end] = travel;
  const angles = stations.map((s) => curve.angle(s));
  const at = (i: number) => stations[clamp(i, 0, end)];
  const half = Math.max(1, Math.round(0.14 * fps));
  const lean = stations.map((s, i) => {
    const speed = ((at(i + half) - at(i - half)) * fps) / (2 * half);
    // The lateral acceleration v²/R sets the inward-banking scale.
    return -MathUtils.radToDeg(Math.atan2(speed * speed * curve.curvature(s), gravity));
  });
  const bank = jointResponse(lean, fps, 3.4, 0.92);
  const ahead = (i: number, seconds: number) => curve.angle(at(i + Math.round(seconds * fps)));
  rows.forEach((r, i) => {
    const station = stations[i];
    r.root.copy(curve.center(station).setY(r.root.y));
    r.rootYaw = angles[i];
    r.kneeOut = 0.086 + 0.073 * Math.abs(curve.curvature(stations[i]));
    r.hipBank += 0.18 * bank[i];
    const chest = ahead(i, 0.13) - angles[i],
      head = ahead(i, 0.4) - angles[i];
    const spineWeights = [0.13, 0.18, 0.25, 0.25, 0.19];
    r.vertebrae!.forEach((v, j) => {
      v[1] += chest * spineWeights[j];
      v[2] += 0.48 * bank[i] * spineWeights[j];
    });
    r.gaze![1] += head - chest;
    r.gaze![2] -= 0.55 * bank[i];
  });
}

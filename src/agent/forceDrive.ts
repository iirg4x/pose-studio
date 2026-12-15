import { Vector3 } from 'three';
import { airForce } from './centroidal';
import { range, type Settings } from './physicalModel';
import { smooth } from './worldTracks';

export interface DriveOptions {
  takeoff: number;
  /** Net vertical impulse after supporting weight, before aerodynamic loss. */
  impulseNs: number;
  loadSeconds?: number;
  stiffnessNpm?: number;
  dampingNsPm?: number;
  tuck?: number;
  stanceWidth?: number;
}

type DriveBody = Pick<Settings, 'totalKg' | 'gravityMps2' | 'air'>;
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const pulse = (t: number) => 2 * Math.sin(Math.PI * clamp(t)) ** 2;

/** Push with a prescribed net impulse. Integrate all phases from rest. No
 * height keys or guessed flight duration enter this simulation. A sampled
 * landing is the nearest display-frame footfall to the descending crossing.
 * The legs absorb the different contact height through compliance. */
export function driveJump(
  cfg: DriveBody,
  fps: number,
  end: number,
  op: DriveOptions,
  substeps = 2,
) {
  const { totalKg: m, gravityMps2: g, air } = cfg;
  const { takeoff: a, impulseNs, loadSeconds = 0.64, stiffnessNpm = 6550, dampingNsPm = 535 } = op;
  range(impulseNs, 'upward impulse', 1, 5000);
  range(loadSeconds, 'loading time', 0.25, 1.5);
  range(stiffnessNpm, 'leg stiffness', 10, 1e6);
  range(dampingNsPm, 'leg damping', 1, 1e5);
  if (!Number.isInteger(a) || a >= end || a < loadSeconds * fps - 1e-5)
    throw Error('Allow the full loading time before takeoff.');
  if (air.windKeys?.length || air.windMps.some((v, i) => i !== 1 && v !== 0))
    throw Error(
      'This drive solves a vertical jump. Use vertical wind or an explicit 3D trajectory.',
    );
  const steps = substeps * Math.ceil(Math.max(8, 600 / fps) / substeps),
    hz = fps * steps,
    dt = 1 / hz,
    bw = m * g;
  // A normalized sin² pulse has unit area and its centroid is at 1/2.
  // Allocate negative and positive impulses by their first moments. During
  // release, fade out the weight-support term with a smooth quintic.
  const T = loadSeconds,
    prep = a / fps - T,
    unload = 0.55 * T,
    push = 0.53 * T,
    release = 0.17 * T;
  const r = (release * g) / 2,
    desiredTravel = 0.105;
  const want = impulseNs / m;
  const u =
    (want * push * 0.5 + r * (push * 0.5 - (release * 2) / 7) - desiredTravel) /
    (T - unload * 0.5 - push * 0.5);
  const effort = want + r + u;
  if (u < 0 || 2 * u > g * unload || want > 5)
    throw Error('This impulse would pull on the floor. Allow more loading time or reduce impulse.');
  const ground = (time: number) => {
    const t = time - prep;
    return (
      bw * (1 - smooth(clamp((t - T + release) / release))) +
      m * ((effort * pulse((t - T + push) / push)) / push - (u * pulse(t / unload)) / unload)
    );
  };
  const forceY = (v: number) => airForce(new Vector3(0, v, 0), air).y;
  const restAir = forceY(0);
  if (Math.abs(restAir) > bw * 0.5)
    throw Error('Wind exceeds the range of this stance controller.');
  let y = 0,
    v = 0,
    land = -1,
    startY = 0,
    launchV = 0,
    crossing = 0;
  let peak = 0,
    minY = 0,
    airImpulse = 0,
    groundImpulse = 0;
  const rows: {
    displacement: number;
    velocity: number;
    normalN: number;
    dragN: number;
    netN: number;
    groundImpulseNs: number;
    airImpulseNs: number;
  }[] = [];
  const dense: typeof rows = [];
  const normal = (t: number, h: number, speed: number) => {
    if (t <= a / fps)
      return Math.max(
        0,
        ground(t) - restAir * (1 - smooth(clamp((t - a / fps + release) / release))),
      );
    if (land < 0 || t <= land / fps) return 0;
    const settled = t - land / fps;
    // Unilateral spring and damper. Increase damping on rebound to settle
    // after the compression. Blend in contact over the shoe loading time.
    const gate = smooth(clamp(settled / 0.045));
    const rebound = 1 + 0.92 * smooth(clamp((speed + 0.12) / 0.3));
    const motor =
      -0.085 * smooth(clamp(settled / 0.11)) * (1 - smooth(clamp((settled - 0.18) / 0.42)));
    return (
      gate * Math.max(0, bw - restAir + stiffnessNpm * (motor - h) - dampingNsPm * rebound * speed)
    );
  };
  const frame = (i: number) => {
    const n = normal(i / hz, y, v),
      drag = forceY(v);
    return {
      displacement: y,
      velocity: v,
      normalN: n,
      dragN: drag,
      netN: n + drag - bw,
      groundImpulseNs: groundImpulse,
      airImpulseNs: airImpulse,
    };
  };
  // Preview the free descent independently. Choosing when the feet engage
  // must never replace the integrated height or reset impact velocity.
  for (let i = 0; i <= end * steps; i++) {
    const t = i / hz;
    if (i === a * steps) {
      startY = y;
      launchV = v;
      peak = y;
    }
    if (i % (steps / substeps) === 0) dense.push(frame(i));
    if (i % steps === 0) rows.push(dense.at(-1)!);
    if (i === end * steps) break;
    const acc = (normal(t, y, v) + forceY(v) - bw) / m;
    const vm = v + (acc * dt) / 2,
      ym = y + (v * dt) / 2;
    const actual = normal(t + dt / 2, ym, vm),
      airN = forceY(vm);
    const last = y;
    y += dt * vm;
    v += (dt * (actual + airN - bw)) / m;
    groundImpulse += actual * dt;
    airImpulse += airN * dt;
    if (i < a * steps) minY = Math.min(y, minY);
    if (i >= a * steps && land < 0) {
      peak = Math.max(peak, y);
      // A flexed touchdown catches the body slightly below the extended
      // release posture. Never pin the centre of mass to this estimate.
      const catchHeight = startY - 0.042;
      if (v < 0 && y <= catchHeight) {
        crossing = (i + (last - catchHeight) / (last - y)) / steps;
        land = Math.round(crossing);
        // A nearest earlier frame may already have been sampled. Rewind
        // only that small interval, then integrate the force from contact.
        if (land * steps <= i) {
          const back = rows.pop()!;
          dense.length = land * substeps;
          y = back.displacement;
          v = back.velocity;
          groundImpulse = back.groundImpulseNs;
          airImpulse = back.airImpulseNs;
          i = land * steps - 1;
        }
      }
    }
    if (!Number.isFinite(y + v)) throw Error('Unstable force input.');
  }
  if (land - a < 4 || end - land < Math.max(6, 0.42 * fps) || !Number.isFinite(crossing))
    throw Error('Use a longer take for the flight and damped landing.');
  if (minY < -0.39 || -minY < 0.02)
    throw Error('The loading stroke is outside leg reach. Revise impulse or duration.');
  return { rows, dense, land, crossing, launchV, startY, rise: peak - startY, minY, steps, hz };
}

import { MathUtils, Quaternion, Vector3 } from 'three';
import { sample } from '../core/model';
import { position } from './contactGeometry';
import type { Observation } from './motionObservations';
import type { Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import type { Route } from './overgroundFeet';
import { smooth, vec } from './worldTracks';

import { stepClock } from './walkRhythm';
import { acceptFirstStep, openingBend } from './gaitInitiation';
import { loadingCurve } from './stepLoading';
import { fitPath, profile } from './gaitFit';

/** Invert leg reach on the solved skeleton. The femur and shank, the roll
 * about the forefoot and the actual hip offsets determine usable height.
 * Resolve the COM path again as the horizontal balance solution changes. */
export function walkingHeight(
  sampler: PoseSampler,
  clip: Clip,
  route: Route,
  floor: number,
  s: number,
) {
  const { project: p } = clip,
    { steps, contacts } = route;
  const bind = (id: string) => position(sampler.rig.rest.get(id)!.world);
  const lengths = (side: Side) => {
    const a = bind('thigh_' + side).distanceTo(bind('calf_' + side));
    const b = bind('calf_' + side).distanceTo(bind('foot_' + side));
    return (angle: number) => a * a + b * b + 2 * a * b * Math.cos(MathUtils.degToRad(angle));
  };
  const left = lengths('l'),
    right = lengths('r');
  const curve = [8, 11, 18.5, 21.5, 19, 15, 11, 9, 8.2, 10.5, 16, 24, 36];
  const input = Array.from({ length: p.end * s + 1 }, (_, i) => {
    const f = i / s + route.offset;
    const rootPose = sample(p.tracks.root, i / s),
      root = vec(rootPose.p),
      heading = new Quaternion(...rootPose.q);
    function support(side: Side) {
      const id = side === 'l' ? 'foot_l' : 'foot_r';
      const ankle = vec(sample(p.tracks[id], i / s).p)
        .applyQuaternion(heading)
        .add(root);
      const c = contacts.find((c) => c.effector === id && c.from <= f && c.to >= f);
      let bend = 7,
        load = 0;
      if (c) {
        const from = c.from || route.rest?.beforeFrames || 0;
        const t = Math.max(0, (f - from) / (c.to - from));
        const first = c.from === 0,
          last = c.to === route.feet.length - 1;
        const on = first
          ? 1
          : smooth(
              Math.min(
                1,
                (f - c.from) /
                  Math.max(1, (steps.find((q) => q.lift > c.from)?.lift ?? c.from + 3) - c.from),
              ),
            );
        const off = last
          ? 1
          : smooth(
              Math.min(
                1,
                (c.to - f) /
                  Math.max(
                    1,
                    c.to -
                      (steps
                        .slice()
                        .reverse()
                        .find((q) => q.land < c.to)?.land ?? 0),
                  ),
              ),
            );
        load = on * off;
        if (first) {
          bend = 9 + 6.5 * Math.sin(t * Math.PI) ** 2;
          if (route.rhythm?.startFromRest)
            bend = MathUtils.lerp(
              bend,
              profile([5, 6, 9, 11, 11, 9, 8, 8, 9, 11, 19], t),
              route.rhythm.startFromRest,
            );
        } else if (last) {
          const u = Math.min(1, (f - c.from) / (route.duration * 0.84));
          bend = profile([9, 15, 18, 15, 12, 10, 9], u);
        } else bend = profile(curve, t);
      }
      let crossingBend = 0;
      if (route.crossing) {
        const { index, leading } = route.crossing;
        const { lift, land } = steps[index + (side === leading ? 0 : 1)];
        // Make room for the folded swing before the toes leave the
        // floor. Near full extension, even small ankle accelerations
        // produce a discontinuous-looking whip at the knee.
        const envelope = (mark: number, radius: number) =>
          smooth(Math.max(0, 1 - Math.abs(f - mark) / (radius * p.fps)));
        crossingBend = Math.max(
          24 * envelope(lift + 0.024 * p.fps, 0.206),
          12 * envelope(land - 0.011 * p.fps, 0.136),
        );
      }
      return { ankle, load, bend, crossingBend };
    }
    let dip = 0,
      reserve = 0;
    if (route.rhythm) {
      const { step, edge, effort } = stepClock(route.rhythm, f);
      // Through mid-stance, keep enough bend for the pelvis to travel
      // over the loaded leg. Let a brisker step use slightly more range.
      // This shapes the reach objective, never the validation rules.
      const fit = edge * route.rhythm.response;
      reserve =
        fit *
        (6 *
          (1 + 0.6 * (effort - 1)) *
          profile(
            [0, 0, 0, 0, 0.24, 0.92, 1, 0.53, 0.25, 0.1, 0],
            MathUtils.euclideanModulo(step, 1),
          ) -
          0.65);
      // Accept weight on the bent leg and rise on the support leg.
      // Keep the excursion within reach of both of the animated feet.
      const phase = 2 * Math.PI * step;
      dip = edge * (-0.004 + 0.01 * Math.cos(phase - 1.0) - 0.004 * Math.cos(2 * phase));
      dip += edge * route.rhythm.roll.drop(phase);
      reserve -= edge * route.rhythm.roll.reserve;
      // Give both legs a little room to absorb a coarse landing. The
      // reserve peaks at heel strike and vanishes by mid-stance.
      reserve += edge * route.rhythm.roll.coarse * 3 * (1 + Math.cos(phase));
      dip -= route.rhythm.transfer * edge * (0.003 + 0.002 * Math.cos(phase + 0.75));
      // Closing behind the supporting shoe lengthens the *previous*
      // step. Keep room to flex the knee while that heel rolls down,
      // especially at large staggers and short braking durations.
      const brake = steps.at(-2)!;
      if (route.rest?.finishOn === brake.side) {
        const near = Math.max(0, 1 - Math.abs(f - brake.land) / (0.72 * route.duration));
        reserve += 6 * smooth(near) * (route.rest.staggerM / 0.24);
      }
    }
    if (route.rhythm?.startFromRest)
      reserve -=
        1.2 *
        route.rhythm.startFromRest *
        (1 - MathUtils.smoothstep(f, route.rest?.beforeFrames ?? 0, steps[0].land));
    let minimumBend = route.rhythm ? 6.7 + 0.6 * route.rhythm.transfer + reserve : 8.1;
    if (route.rhythm?.startFromRest) {
      const first = steps[0];
      const opening = openingBend(f, first.lift, first.land, p.fps);
      minimumBend += route.rhythm.startFromRest * Math.max(0, opening - minimumBend);
    }
    return { l: support('l'), r: support('r'), dip, minimumBend };
  });
  const accel = loadingCurve(route, input.length, s, p.physicalModel?.gravityMps2 ?? 9.81);
  if (route.rhythm?.startFromRest)
    acceptFirstStep(
      input,
      accel,
      steps[0].land * s,
      steps[1].lift * s,
      p.fps * s,
      route.rhythm.startFromRest,
    );
  return (rows: Observation[]) => {
    const limits: number[] = [];
    const goals = rows.map((r, i) => {
      const targets = input[i];
      const current = r.com.y - floor;
      let sum = 0,
        load = 0,
        cap = Infinity;
      function aim(side: Side, reach: (degrees: number) => number) {
        const { ankle, bend, load: w } = targets[side];
        const thigh = r.segments.find((q) => q.id === 'thigh_' + side)!.origin!;
        const diff = new Vector3().subVectors(thigh, ankle);
        const dist = diff.x * diff.x + diff.z * diff.z;
        const at = (deg: number) =>
          current + 0.846 * (Math.sqrt(Math.max(0, reach(deg) - dist)) - diff.y);
        cap = Math.min(cap, at(Math.max(targets[side].crossingBend, targets.minimumBend)));
        sum += w * at(bend);
        load += w;
      }
      aim('l', left);
      aim('r', right);
      limits.push(cap);
      return (load > 1e-5 ? sum / load : cap - 0.002) - targets.dip;
    });
    const smoothing = route.rhythm
      ? 0.053 + 0.019 * route.rhythm.transfer + route.rhythm.roll.smoothing
      : 0.064;
    if (!route.cycle) return fitPath(goals, limits, p.fps * s, smoothing, undefined, 0, accel);
    // Provide neighboring periods for the acceleration penalty. At the
    // shortest supported period each side is over 20 smoothing times long.
    const n = goals.length - 1;
    const extend = (v: number[]) => Array.from({ length: 5 * n }, (_, i) => v[i % n]);
    const center = fitPath(
      extend(goals),
      extend(limits),
      p.fps * s,
      smoothing,
      undefined,
      0,
      accel && extend(accel),
    ).slice(2 * n, 3 * n);
    return [...center, center[0]];
  };
}

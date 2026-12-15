import { MathUtils, Vector3 } from 'three';
import type { Shoes } from './contactGeometry';
import { profile } from './gaitFit';
import { initialSupport, transferFromRest } from './gaitInitiation';
import type { Route } from './overgroundFeet';
import type { Side } from './physicalModel';
import { heelShare } from './stepLoading';
import { leftOf, tangent } from './walkCurve';
import { stepClock } from './walkRhythm';
import { arc, smooth } from './worldTracks';

const { lerp, clamp } = MathUtils;
const ease = (t: number) => smooth(clamp(t, 0, 1));
const direction = (s: Side) => (s === 'l' ? 1 : -1);

// Fitted in the sole frame from Horst et al. (2019). See MECHANICS.md.
// Each pair gives forward and outward displacement from the sole centre
// in mm. Incoming heel, single support and push-off share endpoints.
// The final pressure solve still uses only the instantaneous support.
const loading = {
  accept: [
    [-126, -119, -109, -96, -81, -65],
    [0, 0, 1, 2, 3, 4],
  ],
  support: [
    [-65, -53, -39, -18, 4, 21, 38, 47, 51, 55, 59],
    [4, 4, 4, 5, 6, 5, 4, 2, -4, -8, -13],
  ],
  push: [
    [59, 63, 69, 83, 94, 103],
    [-13, -13, -13, -10, -4, 0],
  ],
};
// A fore-aft pressure ramp inside each planted footprint, with simultaneous
// unloading/loading while both feet touch. Coordinates are local to the shoe.
export function groundPath(route: Route, shoes: Shoes, s: number) {
  const { steps, feet, duration } = route;
  const at = (f: number, side: Side, z: number) => {
    const g = feet[Math.round(f)][side],
      shoe = shoes[side];
    const line = shoe.toe.clone().sub(shoe.heel).applyQuaternion(shoe.rest).normalize();
    if (g.yaw) line.applyAxisAngle(new Vector3(0, 1, 0), MathUtils.degToRad(g.yaw));
    return g.mark.clone().addScaledVector(line, z);
  };
  const fitted = (frame: number, side: Side, curves: number[][], phase: number) => {
    const yaw = feet[Math.round(frame)][side].yaw;
    return at(frame, side, 0.001 * profile(curves[0], phase)).addScaledVector(
      leftOf(yaw),
      direction(side) * 0.001 * profile(curves[1], phase),
    );
  };
  const { rest } = route;
  const stand = (f: number, loaded?: Side, bias = 0, line = -0.035) =>
    at(f, 'l', line).lerp(at(f, 'r', line), 0.5 - (loaded ? direction(loaded) * bias : 0));
  const n = feet.length - 1;
  const initiation = route.rhythm?.startFromRest ?? 0;
  const support = steps[0].side === 'l' ? 'r' : 'l';
  const supportX = feet[0][support].mark.x;
  const start = stand(0, rest?.startOn, 0.19),
    finish = stand(n, rest?.finishOn, 0.27, -0.035 - (rest?.staggerM ?? 0) * 0.21);
  const first = steps[0],
    last = steps.at(-1)!;
  const origin = initiation ? stand(0, support, -0.134, -0.011) : start;
  const trailing = rest && last.side !== rest.finishOn;
  const brake = trailing ? 0.078 - 0.43 * rest.staggerM : 0.078;
  function path(f: number) {
    if (f <= first.lift) {
      const before = rest?.beforeFrames ?? 0;
      const u = Math.max(0, (f - before) / (first.lift - before));
      const point = start.clone().lerp(at(f, first.side === 'l' ? 'r' : 'l', -0.1), ease(u));
      point.x += direction(first.side) * 0.047 * arc(u);
      point.z -= 0.028 * arc(u);
      if (initiation) transferFromRest(point, origin, supportX, u, initiation);
      return point;
    }
    if (f >= last.land) {
      const u = Math.min(1, (f - last.land) / (n - (rest?.afterFrames ?? 0) - last.land));
      const target = at(f, steps.at(-2)!.side, brake);
      return target
        .lerp(finish, ease(u))
        .addScaledVector(
          tangent(rest ? (route.curve?.yawDeg ?? 0) : (last.yawDeg ?? 0)),
          (trailing ? 0.012 : rest ? 0.043 : 0.062) * arc(u),
        );
    }
    let i = 0;
    while (f > steps[i].land) i++;
    const step = steps[i],
      prev = steps[i - 1];
    const other: Side = step.side === 'l' ? 'r' : 'l';
    const front = step.end ? brake : 0.108;
    const heel = step.start ? -0.1 : -0.109;
    const placement = prev && !prev.start && !step.end ? (route.rhythm?.footPlacement ?? 0) : 0;
    if (f < step.lift) {
      const u = (f - prev.land) / (step.lift - prev.land);
      const from = at(f, step.side, 0.108),
        to = at(f, other, heel);
      // The outgoing side and incoming heel are narrow patches near
      // double support. Move the target between the actual patch centres.
      const newHeel = at(f, other, -0.14);
      to.lerp(newHeel, 1 - ease((u - 0.58) / 0.42));
      // Shape the share carried by the arriving heel while both feet
      // touch. Preserve the exact unloaded endpoints and starting steps.
      const amount = step.end || prev.start ? 0 : (route.rhythm?.transfer ?? 0);
      const load = amount ? lerp(ease(u), heelShare(u), amount) : ease(u);
      if (placement) {
        from.lerp(fitted(f, step.side, loading.push, u), placement);
        to.lerp(fitted(f, other, loading.accept, u), placement);
      }
      return from.lerp(to, load);
    }
    const t = (f - step.lift) / (step.land - step.lift);
    const u = step.start
      ? profile([0, 0.02, 0.055, 0.1, 0.26, 0.92, 1, 1, 1, 1, 1], t)
      : i >= steps.length - 2
        ? profile([0, 0.19, 0.405, 0.616, 0.75, 0.875, 0.975, 1, 1, 1, 1], t)
        : i === steps.length - 3
          ? profile([0, 0.13, 0.28, 0.51, 0.68, 0.82, 0.97, 1, 1, 1, 1], t)
          : profile([0, 0.037, 0.103, 0.21, 0.35, 0.69, 0.95, 1, 1, 1, 1], t);
    const point = at(f, other, lerp(heel, front, u));
    const interior = Math.min(1, Math.max(0, ((step.land - f) / duration) * 3));
    if (!step.start)
      point.addScaledVector(
        leftOf(prev.yawDeg ?? 0),
        -direction(other) *
          (0.009 - 0.012 * (route.rhythm?.footPlacement ?? 0)) *
          arc(t) *
          interior,
      );
    if (placement) point.lerp(fitted(f, other, loading.support, t), placement);
    if (step.start && initiation) initialSupport(point, origin, supportX, t, initiation);
    return point;
  }
  return Array.from({ length: n * s + 1 }, (_, i) => {
    const p = path(i / s);
    if (route.rhythm) {
      const { step, edge } = stepClock(route.rhythm, i / s);
      const phase = step / 2 + (route.lead === 'l' ? 0.5 : 0);
      const yaw = route.curve ? route.curve.angle(route.curve.project(p)) : 0;
      p.addScaledVector(
        leftOf(yaw),
        lerp(0.019 + 0.01 * route.rhythm.response, 0.003, route.rhythm.footPlacement) *
          edge *
          Math.cos(Math.PI * 2 * (phase - 0.31)),
      );
    }
    return p;
  });
}

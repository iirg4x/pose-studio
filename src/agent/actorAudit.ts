import { Bone, MathUtils, SkinnedMesh, Vector3, type Group } from 'three';
import { bootSurface } from './actorBody';
import { surfaceSeparation } from './actorSurface';
import { actorLimits } from './actorLimits';
import { handSurfaces } from './actorHands';
import { pivotStep } from './actorFoot';
import type { ActorMotion } from './actorMotion';
import { orientation, position, round, xyz } from './contactGeometry';
import { sides, type Side } from './physicalModel';

type Metric = {
  frame: number;
  measured: number;
  limit: number;
  unit: string;
  direction: 'above' | 'below';
  side: 'left' | 'right' | 'center';
  joint: string;
  rule: string;
};
type Patch = { skin: Vector3[]; low: number; at: Vector3 };
const at = (b: Bone) => position(b.matrixWorld);

/** Check the actual playback scene, not just the IK targets. Alternate
 * exported keys with interpolated half-samples to catch floor dives. */
export function actorAudit(motion: ActorMotion) {
  const { body, legRows, sub, hz, floor, cycle, tolerances } = motion;
  const { mapping } = body;
  const peaks = new Map<string, Metric>();
  const failed = new Map<string, Metric>();
  const measure = (
    rule: string,
    joint: string,
    side: Side | undefined,
    frame: number,
    measured: number,
    limit: number,
    unit: string,
    direction: 'above' | 'below' = 'above',
  ) => {
    if (!Number.isFinite(measured))
      throw Error('Nonfinite character measurement at frame ' + frame);
    const worse = (prior: Metric | undefined) =>
      !prior || (direction === 'above' ? measured > prior.measured : measured < prior.measured);
    const violation = direction === 'above' ? measured > limit + 1e-8 : measured < limit - 1e-8;
    const key = rule + ':' + joint;
    const peak = worse(peaks.get(rule));
    if (!peak && (!violation || !worse(failed.get(key)))) return;
    const item: Metric = {
      rule,
      joint,
      side: side === 'l' ? 'left' : side === 'r' ? 'right' : 'center',
      frame: round(frame),
      measured,
      limit,
      unit,
      direction,
    };
    if (peak) peaks.set(rule, item);
    // Keep the worst failing sample for each joint. One severe
    // right-side violation must never hide a left-side one.
    if (violation) failed.set(key, item);
  };
  const bones = new Map<string, Bone>();
  let anatomy: ReturnType<typeof actorLimits>;
  let readHands: ReturnType<typeof handSurfaces>;
  const joint = (name: string) => {
    const bone = bones.get(mapping[name]);
    if (!bone) throw Error('Missing ' + name + ' after character export.');
    return bone;
  };
  function boot(side: Side, mesh: SkinnedMesh) {
    const hip = joint('thigh_' + side),
      knee = joint('calf_' + side),
      ankle = joint('foot_' + side);
    const foot = bootSurface(mesh, ankle, joint('ball_' + side), side);
    const name = ankle.name;
    let previous: Patch | undefined;
    // A stance can straddle the end of a repeating take. Join its
    // two pieces before judging total travel of the support patch.
    let travel = 0,
      entryTravel = 0;
    let entry = cycle && legRows[side][0].planted;
    const frames: Vector3[] = [];
    let bend = Infinity;
    return (i: number) => {
      const f = i / sub;
      const planted = legRows[side][Math.floor(i)].planted && legRows[side][Math.ceil(i)].planted;
      const skin: Vector3[] = [],
        a = at(ankle),
        b = at(knee);
      const low = foot.read(skin);
      const gap = (a.y + low - floor) * 1000;
      const pitch = MathUtils.radToDeg(b.clone().sub(at(hip)).angleTo(a.clone().sub(b)));
      bend = Math.min(bend, pitch);
      // Retain a small margin from the straight-leg IK singularity.
      // Anatomical flexion is checked separately with the clip's bend rules.
      measure('kneeExtension', knee.name, side, f, pitch, 1, 'deg', 'below');
      measure(
        'penetration',
        name,
        side,
        f,
        Math.max(0, -gap),
        Math.min(3, tolerances.penetrationMm),
        'mm',
      );
      if (planted) {
        measure('gap', name, side, f, Math.max(0, gap), Math.min(3, tolerances.gapMm), 'mm');
        const now = { skin, low, at: a };
        if (previous) {
          // Accumulate tangential slip along the patch. Equal slides
          // in opposite directions cannot cancel one another.
          const delta = a.clone().sub(previous.at).sub(pivotStep(previous, now)).setY(0);
          travel += 1000 * delta.length();
          const joined = cycle && i === last && !entry ? entryTravel : 0;
          measure('slip', name, side, f, travel + joined, Math.min(5, tolerances.driftMm), 'mm');
        }
        previous = now;
      } else {
        if (entry) {
          entryTravel = travel;
          entry = false;
        }
        previous = undefined;
        travel = 0;
      }
      if (Number.isInteger(i)) frames.push(b);
      return { points: skin.map((p) => p.clone().add(a)), bend, frames };
    };
  }
  let feet: Record<Side, ReturnType<typeof boot>>;
  const centers: Vector3[] = [];
  const flex = { l: Infinity, r: Infinity };
  const knees: Record<Side, Vector3[]> = { l: [], r: [] };
  const starts = new Map<
    string,
    { p: Vector3; q: ReturnType<typeof orientation>; next?: Vector3; prior?: Vector3 }
  >();
  const sideFor = new Map<string, Side>();
  for (const [slot, name] of Object.entries(mapping))
    for (const s of sides) if (slot.endsWith('_' + s)) sideFor.set(name, s);
  let samples = 0,
    closest = Infinity,
    near = 0;
  const last = motion.centers.length - 1;
  const displacement = motion.paths[last].clone().sub(motion.paths[0]);
  function attach(scene: Group) {
    const meshes: SkinnedMesh[] = [];
    scene.traverse((o) => {
      if (o instanceof Bone) {
        bones.set(o.name, o);
        // The supplied rigs also have unmapped toe tips, finger tips
        // and platform helpers. Attribute a seam failure to their side.
        if (!sideFor.has(o.name)) {
          const side = /^Rig([LR])[A-Z]/.exec(o.name)?.[1];
          if (side) sideFor.set(o.name, side === 'L' ? 'l' : 'r');
        }
      }
      if (o instanceof SkinnedMesh) meshes.push(o);
    });
    const mesh = meshes.find((m) => m.name === body.boot);
    if (!mesh || meshes.length !== body.target.meshes.filter((m) => m.visible).length)
      throw Error('Character outfit changed during GLB export.');
    scene.updateMatrixWorld(true);
    anatomy = actorLimits(motion, bones);
    readHands = handSurfaces(meshes);
    feet = { l: boot('l', mesh), r: boot('r', mesh) };
  }
  function observe(i: number) {
    if (i !== samples / 2) throw Error('Out-of-order character samples.');
    samples++;
    anatomy.observe(i);
    const surface = readHands();
    for (const side of sides) {
      const clear = surfaceSeparation(surface[side], surface.clothing);
      // Overlapping convex envelopes give no guaranteed clearance.
      // Do not report a negative lower bound as a penetration depth.
      measure(
        'handClearance',
        mapping['hand_' + side],
        side,
        i / sub,
        1000 * Math.max(0, clear),
        1,
        'mm',
        'below',
      );
    }
    const left = feet.l(i),
      right = feet.r(i);
    flex.l = left.bend;
    flex.r = right.bend;
    knees.l = left.frames;
    knees.r = right.frames;
    const gap = surfaceSeparation(left.points, right.points);
    if (gap < closest) {
      closest = gap;
      near = i / sub;
    }
    if (Number.isInteger(i)) centers.push(at(joint('pelvis')));
    if (cycle && (i === 0 || i === 1 || i === last - 1 || i === last)) {
      for (const [name, b] of bones) {
        const p = at(b),
          q = orientation(b.matrixWorld);
        if (!i) {
          starts.set(name, { p, q });
          continue;
        }
        const entry = starts.get(name)!;
        if (i === 1) entry.next = p;
        if (i === last - 1) entry.prior = p;
        if (i !== last) continue;
        const side = sideFor.get(name);
        if (entry.next && entry.prior) {
          const into = p.clone().sub(entry.prior),
            out = entry.next.clone().sub(entry.p);
          measure(
            'velocitySeam',
            name,
            side,
            i / sub,
            into.distanceTo(out) * hz,
            tolerances.seamMps,
            'm/s',
          );
        }
        measure(
          'seam',
          name,
          side,
          i / sub,
          p.sub(displacement).distanceTo(entry.p) * 1000,
          tolerances.seamMm,
          'mm',
        );
        measure(
          'rotationSeam',
          name,
          side,
          i / sub,
          MathUtils.radToDeg(q.angleTo(entry.q)),
          tolerances.seamDeg,
          'deg',
        );
      }
    }
  }
  function finish() {
    if (samples !== 2 * last + 1) throw Error('Incomplete character playback verification.');
    const stride = Math.max(1, Math.round(hz / 60));
    // Keep derivatives comparable across presentation frame rates.
    function acceleration(values: Vector3[], tag: string, name: string, side?: Side) {
      const point = (i: number) => {
        if (i >= 0 && i <= last) return values[i];
        const lap = Math.floor(i / last);
        return values[i - lap * last].clone().addScaledVector(displacement, lap);
      };
      // A translated repeat also has a measurable acceleration at
      // frame zero. An open take has no samples beyond its endpoints.
      const lo = cycle ? 0 : stride,
        hi = cycle ? last : last + 1 - stride;
      for (let i = lo; i < hi; i++) {
        const v = point(i - stride)
          .clone()
          .add(point(i + stride))
          .addScaledVector(values[i], -2);
        const value = (side ? v.length() : Math.abs(v.y)) * (hz / stride) ** 2;
        measure(tag, name, side, i / sub, value, side ? 90 : 12, 'm/s^2');
      }
    }
    acceleration(centers, 'pelvisVerticalAcceleration', mapping.pelvis);
    for (const side of sides)
      acceleration(knees[side], 'kneeAcceleration', mapping['calf_' + side], side);
    measure(
      'bootClearance',
      mapping.foot_l + ' / ' + mapping.foot_r,
      undefined,
      near,
      1000 * closest,
      1,
      'mm',
      'below',
    );
    const clean = (v: Metric) => ({ ...v, measured: round(v.measured) });
    const measurements = Array.from(failed.values()).map((q) => ({
      ...clean(q),
      kind: 'character' as const,
      bone: q.joint,
      ...(q.unit === 'deg' ? { measuredDeg: round(q.measured), limitDeg: q.limit } : {}),
      excess: round(Math.abs(q.measured - q.limit)),
      remedy:
        q.rule.endsWith('Seam') || q.rule === 'seam'
          ? 'Check both ends at the default export rate. Match the direction and speed of the last step to the first.'
          : q.rule === 'handClearance'
            ? 'Inspect the passing fingers, thigh and belt. Move the arm clear of the outfit on the source and recheck the transfer.'
            : q.rule === 'bootClearance'
              ? 'Widen the step slightly and inspect the swinging boot against the supporting leg.'
              : q.rule === 'kneeAcceleration' ||
                  q.rule === 'kneeExtension' ||
                  q.rule === 'pelvisVerticalAcceleration'
                ? 'Reduce the step length or allow more time for weight transfer. Check the last swing and first stance samples.'
                : 'Inspect the rolling sole and release timing. Refit the foot contact on the original walk.',
    }));
    const assessed = anatomy.finish();
    if (assessed.boneChecks.samples !== samples) throw Error('Incomplete target joint checks.');
    const failures = [...assessed.failures, ...measurements];
    return {
      ok: failures.length === 0,
      failures,
      boneChecks: assessed.boneChecks,
      samples,
      rateHz: 2 * hz,
      bones: bones.size,
      travelScale: round(motion.travel),
      legScale: round(motion.scale),
      rootTravelM: xyz(displacement),
      passes: motion.passes,
      shoulderAdjustmentDeg: motion.shoulderAdjustmentDeg,
      minimumBendDeg: { l: round(flex.l), r: round(flex.r) },
      boots: { closestMm: round(1000 * closest), frame: round(near) },
      peaks: Object.fromEntries([...peaks].map(([key, v]) => [key, clean(v)])),
      forces: 'authoringRigOnly' as const,
    };
  }
  return { attach, observe, finish };
}
export type ActorAudit = ReturnType<typeof actorAudit>;

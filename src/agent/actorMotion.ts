import { Vector3 } from 'three';
import { fitHands } from './actorHands';
import { actorBody, bendAt, type ActorAsset } from './actorBody';
import { fitSeries, liftBoot, registerBoot, vertical, type LegFrame } from './actorFoot';
import { measureShoe, orientation, position } from './contactGeometry';
import { sampleShoes } from './motionObservations';
import { physicalSettings, sides, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';

function checkWalk(sampler: PoseSampler, clip: Clip) {
  const p = clip.project;
  const cfg = physicalSettings(sampler, clip, p.physicalModel ?? {});
  if (
    cfg.payloads.length ||
    cfg.loads.length ||
    cfg.obstacles.length ||
    cfg.groundVelocity.some((v) => v !== 0) ||
    !cfg.contacts?.length ||
    cfg.contacts.some(
      (c) => !c.effector.startsWith('foot_') || !c.target || c.patch !== 'roll' || c.relativeTo,
    )
  )
    throw Error(
      'Choose an unloaded overground walk with rolling foot contacts on a stationary floor for the character pass.',
    );
  if (p.loop?.enabled && (p.loop.start !== 0 || p.loop.end !== p.end))
    throw Error('Choose a full-length walking loop.');
  return cfg;
}

/** Transfer body orientation with the editor's anatomical frames. Fit the
 * target's own legs and skinned boots on their native skeleton. Never use
 * the author's force result as a measurement of the character. */
export async function actorMotion(
  sampler: PoseSampler,
  clip: Clip,
  asset: ActorAsset,
  sub: number,
) {
  const cfg = checkWalk(sampler, clip);
  const p = clip.project,
    hz = p.fps * sub,
    count = p.end * sub + 1,
    cycle = !!p.loop?.enabled;
  const floor = cfg.floorY;
  const shoes = sampleShoes(sampler, clip, cfg);
  const body = await actorBody(sampler, asset);
  const { scale, target, legs, fit } = body;
  const travel = scale * fit.travel;
  const origin = target.root.position.clone();
  const paths: Vector3[] = [];
  const headings: ReturnType<typeof orientation>[] = [];
  const lifts = (s: Side) =>
    cfg
      .contacts!.filter(
        (c) =>
          c.effector === 'foot_' + s &&
          (c.to < p.end ||
            (cycle && !cfg.contacts!.some((d) => d.from === 0 && d.effector === c.effector))),
      )
      .flatMap((c) => (cycle ? [c.to - p.end, c.to, c.to + p.end] : [c.to]));
  const releases = { l: lifts('l'), r: lifts('r') };
  const sourceRoot = orientation(sampler.rig.rest.get('root')!.world).invert();
  const legRows: Record<Side, LegFrame[]> = { l: [], r: [] };
  const snapshots: Float64Array[] = [];
  const centers: Vector3[] = [];
  const outward = (side: Side) => Math.max(0, legs[side].surface.medial + 0.024 - 0.058 * travel);
  const offset = { l: outward('l'), r: -outward('r') };
  try {
    for (let i = 0; i < count; i++) {
      const frame = i / sub;
      sampler.solve(clip, frame);
      target.apply();
      for (const side of sides) {
        const release = releases[side].reduce(
          (near, t) => (Math.abs(t - frame) < Math.abs(near - frame) ? t : near),
          Infinity,
        );
        legs[side].roll((frame - release) / p.fps);
      }
      paths.push(sampler.rig.position('root').multiplyScalar(travel).setY(0));
      snapshots.push(body.snapshot());
      const root = orientation(sampler.rig.bones.get('root')!.matrixWorld).multiply(sourceRoot);
      headings.push(root);
      const across = new Vector3(1, 0, 0).applyQuaternion(root).setY(0).normalize();
      const center = sampler.rig.position('pelvis').multiplyScalar(travel).setY(0);
      const base = position(body.pelvis.matrixWorld);
      centers.push(center);
      for (const side of sides) {
        const { hip, surface } = legs[side];
        const [thigh, knee, ankle] = ['thigh', 'calf', 'foot'].map((n) =>
          sampler.rig.position(n + '_' + side),
        );
        const nominal = ankle
          .clone()
          .multiplyScalar(travel)
          .addScaledVector(across, offset[side])
          .addScaledVector(new Vector3(-across.z, 0, across.x), fit.forward);
        const planted = cfg.contacts!.some(
          (c) => c.effector === 'foot_' + side && c.from <= frame && frame <= c.to,
        );
        const shoe = measureShoe(sampler.rig, side, shoes[side], floor);
        const skin: Vector3[] = [];
        legRows[side].push({
          ...bendAt(thigh, knee, ankle),
          hip: position(hip.matrixWorld).sub(base).add(center),
          flat: Math.abs(shoe.heel.y - shoe.toe.y),
          skin,
          low: surface.read(skin),
          nominal,
          ankle: nominal.clone(),
          planted,
          clearance: planted ? 0 : Math.max(0, scale * (shoe.min - floor)),
        });
      }
    }
    function display(i: number) {
      target.root.position.copy(origin).add(paths[i]);
      body.restore(snapshots[i]);
      body.place(centers[i]);
      for (const side of sides) legs[side].solve(legRows[side][i], i / sub);
    }
    // Some boots blend part of the heel into the shin. Re-evaluate
    // those vertices after IK until the predicted support is stationary.
    let residual = Infinity,
      passes = 0;
    for (; passes < 10 && residual > 0.000025; ) {
      passes++;
      for (const side of sides) registerBoot(legRows[side], hz, cycle);
      const bounds: number[] = [],
        goals: number[] = [];
      for (let i = 0; i < count; i++) {
        let sum = 0,
          weight = 0,
          bound = Infinity;
        for (const side of sides) {
          const r = legRows[side][i],
            size = legs[side].size;
          if (!r.planted) continue;
          const base = floor - r.low - r.hip.y;
          const goal = base + vertical(r, size, r.flex);
          // Near double support, prioritise the extended leg and
          // reserve knee flexion even at the transition in load.
          const w = 1 / (0.03 + r.flex * r.flex);
          sum += w * goal;
          weight += w;
          const rows = legRows[side];
          const prior = rows[i - 1] ?? (cycle ? rows[count - 2] : undefined);
          let reserve = Math.max(0.058, fit.reserve * r.flex);
          // If the swing approached full extension, lowering the pelvis
          // a millimetre or two before heel-down avoids an abrupt bend
          // when the stance foot becomes locked.
          if (prior && !prior.planted) {
            let extension = Infinity;
            for (let k = 1; k <= Math.ceil(0.08 * hz); k++) {
              const before = rows[i - k] ?? (cycle ? rows[i - k + count - 1] : undefined);
              if (!before || before.planted) break;
              extension = Math.min(extension, before.flex);
            }
            const blend = Math.max(0, Math.min(1, (0.135 - extension) / 0.05));
            reserve += blend * Math.max(0, 0.17 - reserve);
          }
          bound = Math.min(bound, base + vertical(r, size, reserve));
        }
        if (!weight)
          throw Error(
            'Both feet leave the floor at frame ' + i / sub + '. Use an overground walk.',
          );
        bounds.push(bound);
        goals.push(Math.min(sum / weight, bound));
      }
      const heights = fitSeries(goals, bounds, hz, 0.054, undefined, 0.033, cycle);
      // The least-squares penalties are soft. Spread residual reach
      // errors over a short neighbourhood before enforcing the bound.
      // A one-frame clamp would leave a spike in pelvic acceleration.
      for (let pass = 0; pass < Math.min(count, 120); pass++) {
        let excess = 1e-8,
          peak = 0;
        for (let j = 0; j < count; j++)
          if (heights[j] - bounds[j] > excess) {
            excess = heights[j] - bounds[j];
            peak = j;
          }
        if (excess <= 1e-8) break;
        for (let j = 0; j < count; j++) {
          const dt = Math.abs(j - peak);
          const u = (cycle ? Math.min(dt, count - 1 - dt) : dt) / (0.08 * hz);
          heights[j] -= excess * Math.exp(-u * u);
        }
      }
      for (let i = 0; i < count; i++) heights[i] = Math.min(heights[i], bounds[i]);
      for (let i = 0; i < count; i++) centers[i].y = heights[i];
      for (const side of sides)
        liftBoot(
          legRows[side],
          legs[side].size,
          heights,
          floor,
          hz,
          cycle,
          asset.character === 'female',
        );
      residual = 0;
      for (let i = 0; i < count; i++) {
        display(i);
        for (const side of sides) {
          const r = legRows[side][i];
          const low = legs[side].surface.read(r.skin);
          if (r.planted) residual = Math.max(residual, Math.abs(r.low - low));
          r.low = low;
        }
      }
    }
    const arms = fitHands(body, headings, display);
    return {
      body,
      display(i: number) {
        display(i);
        arms.apply(i);
      },
      shoulderAdjustmentDeg: arms.shoulderAdjustmentDeg,
      legRows,
      centers,
      passes,
      residual,
      scale,
      offset,
      hz,
      sub,
      floor,
      cycle,
      paths,
      project: p,
      headings,
      travel,
      tolerances: cfg.tolerances,
    };
  } catch (e) {
    target.dispose();
    throw e;
  }
}
export type ActorMotion = Awaited<ReturnType<typeof actorMotion>>;

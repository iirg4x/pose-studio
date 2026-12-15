import { Box3, type Vector3 } from 'three';
import { measureShoe, round, xyz, type Shoes } from './contactGeometry';
import { lowSole } from './soleCrossing';
import { sides, type Settings, type Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import type { LowBox } from './crossing';

export interface PassageSample {
  side: Side;
  obstacle: string;
  clearanceMm: number;
  minimumMm: number;
  point: Vector3;
}
export type SoleFrame = {
  frame: number;
  footprints: Record<Side, Box3>;
  crossings?: PassageSample[];
};
export interface Passage {
  side: Side;
  entryClearanceMm?: number;
  obstacle: string;
  from: number;
  to: number;
  frame: number;
  clearanceMm: number;
  minimumMm: number;
  point: ReturnType<typeof xyz>;
  samples: number;
}

export function groundBoxes(cfg: Settings): LowBox[] {
  return cfg.obstacles.filter(
    (o): o is LowBox => 'min' in o && o.min[1] <= cfg.floorY + 1e-7 && o.max[1] > cfg.floorY,
  );
}

export function inspectSole(points: Vector3[], side: Side, boxes: LowBox[], cfg: Settings) {
  const samples: PassageSample[] = [];
  for (const box of boxes) {
    const point = lowSole(points, box);
    if (point)
      samples.push({
        side,
        obstacle: box.name,
        clearanceMm: 1000 * (point.y - box.max[1]),
        minimumMm: cfg.treads.includes(box)
          ? -cfg.tolerances.penetrationMm
          : box.marginM === undefined
            ? -cfg.tolerances.overlapMm
            : box.marginM * 1000,
        point,
      });
  }
  return samples;
}

function nearBox(a: SoleFrame, b: SoleFrame, boxes: LowBox[]) {
  if (a.crossings?.length || b.crossings?.length) return true;
  // A narrow threshold can pass all the way under a shoe between
  // frames. Test the combined bounds even when neither endpoint hits.
  for (const side of sides) {
    const { min, max } = a.footprints[side].clone().union(b.footprints[side]).expandByScalar(0.005);
    if (
      boxes.some(
        (q) => min.x <= q.max[0] && max.x >= q.min[0] && min.z <= q.max[2] && max.z >= q.min[2],
      )
    )
      return true;
  }
  return false;
}

export function auditPassages(
  sampler: PoseSampler,
  clip: Clip,
  shoes: Shoes,
  cfg: Settings,
  timeline: SoleFrame[],
  check: (frame: number, q: PassageSample) => void,
) {
  const boxes = groundBoxes(cfg);
  const crossings: Passage[] = [];
  let active = new Map<string, Passage>();
  let additionalSoleSamples = 0,
    overlapMm = 0;
  type Sample = Pick<SoleFrame, 'frame' | 'crossings'>;
  const read = (frame: number) => {
    sampler.solve(clip, frame);
    additionalSoleSamples++;
    const crossings = sides.flatMap((side) => {
      const shoe = measureShoe(sampler.rig, side, shoes[side], cfg.floorY);
      return inspectSole(shoe.points, side, boxes, cfg);
    });
    return { frame, crossings };
  };
  const record = ({ frame, crossings: samples }: Sample) => {
    if (!active.size && !samples?.length) return;
    const next = new Map<string, Passage>();
    for (const q of samples ?? []) {
      check(frame, q);
      const key = q.side + ':' + q.obstacle;
      const hit = { frame: round(frame), point: xyz(q.point), clearanceMm: round(q.clearanceMm) };
      let pass = active.get(key);
      if (!pass) {
        pass = {
          ...hit,
          ...(cfg.treads.some((b) => b.name === q.obstacle)
            ? { entryClearanceMm: hit.clearanceMm }
            : {}),
          side: q.side,
          obstacle: q.obstacle,
          from: hit.frame,
          to: hit.frame,
          minimumMm: round(q.minimumMm),
          samples: 0,
        };
        crossings.push(pass);
      }
      if (hit.clearanceMm < pass.clearanceMm) Object.assign(pass, hit);
      pass.to = hit.frame;
      pass.samples++;
      next.set(key, pass);
      overlapMm = Math.max(overlapMm, -q.clearanceMm);
    }
    active = next;
  };
  // Evaluate the original rig and curves, never a linearly blended
  // hull. Bisect changes of supporting edge down to ~30 microseconds.
  // These extra shoe queries must not disturb the force stencil, the
  // contact reference points or the motion timing of the full-body pass.
  const interval = (a: Sample, b: Sample, depth: number) => {
    const u = a.crossings ?? [],
      v = b.crossings ?? [];
    if (
      depth &&
      (u.length !== v.length ||
        u.some((x, i) => x.side !== v[i].side || x.obstacle !== v[i].obstacle))
    ) {
      const frame = round((a.frame + b.frame) / 2);
      if (frame > a.frame && frame < b.frame) {
        const mid = read(frame);
        interval(a, mid, depth - 1);
        interval(mid, b, depth - 1);
        return;
      }
    }
    record(b);
  };
  for (let i = 0; i < timeline.length; i++) {
    const a = timeline[i - 1],
      b = timeline[i];
    if (!a || !nearBox(a, b, boxes)) {
      record(b);
      continue;
    }
    const count = Math.min(32, Math.ceil(((b.frame - a.frame) * 480) / clip.project.fps - 1e-7));
    let last: Sample = a;
    for (let j = 1; j < count; j++) {
      const f = round(a.frame + ((b.frame - a.frame) * j) / count);
      if (f <= last.frame || f >= b.frame) continue;
      const current = read(f);
      interval(last, current, 6);
      last = current;
    }
    interval(last, b, 6);
  }
  if (additionalSoleSamples) sampler.solve(clip, timeline.at(-1)!.frame);
  return { crossings, additionalSoleSamples, overlapMm };
}

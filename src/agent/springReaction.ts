import { Matrix4, Vector3 } from 'three';
import type { Project, V3 } from '../core/model';
import { round, xyz } from './contactGeometry';
import { padOrientation } from './pressPad';
import { propPlacement } from './payloadBox';
import type { ExternalLoad, Side, SpringPad } from './physicalModel';
import type { Observation } from './motionObservations';

export interface PressSample {
  body: string;
  side: Side;
  cap: SpringPad['cap'];
  post: SpringPad['post'];
  position: V3;
  depthMm: number;
  forceN: number;
  capErrorMm: number;
  postErrorMm: number;
  penetrationMm: number;
  tipErrorMm?: number;
}

// Compare material points on the visible mesh, including the face and
// base. An unchanged pivot alone misses a rotated or scaled prop.
function deviation(world: Matrix4, origin: Vector3, axis: Vector3, marks: V3[]) {
  const rotation = padOrientation(axis);
  let worst = origin.distanceTo(worldPosition(world));
  for (const local of marks) {
    const v = new Vector3(...local);
    worst = Math.max(
      worst,
      v.clone().applyMatrix4(world).distanceTo(v.applyQuaternion(rotation).add(origin)),
    );
  }
  return round(worst * 1000);
}
function worldPosition(m: Matrix4) {
  return new Vector3().setFromMatrixPosition(m);
}

/** Hooke's law uses the solved cap transform, including the editor's
 * visual offset. A keyed pose can change the reaction after creation. */
export function springReaction(
  project: Project,
  load: ExternalLoad,
  frame: number,
  floor: number,
  transform: (name: string) => Matrix4,
  measure: boolean,
) {
  const { cap, post, origin, travelM } = load.spring!;
  const visual = (id: typeof cap | typeof post) =>
    transform(id).clone().multiply(propPlacement(project.props![id]!));
  const active = frame >= load.from && frame <= load.to;
  const rest = new Vector3(...origin);
  const axis = new Vector3(...load.forceN).normalize().negate();
  const face = visual(cap);
  const position = worldPosition(face);
  const depth = position.clone().sub(rest).dot(axis);
  const ratio = active ? Math.max(0, depth) / travelM : 0;
  if (!measure) return { ratio };
  const expected = rest
    .clone()
    .addScaledVector(axis, active ? Math.min(travelM, Math.max(0, depth)) : 0);
  const tip = new Vector3(...load.offset!).applyMatrix4(transform(load.body));
  const local = tip.clone().applyMatrix4(face.clone().invert());
  const penetration =
    Math.abs(local.x) <= 0.038 && Math.abs(local.y) <= 0.038 ? Math.max(0, local.z) : 0;
  const height = origin[1] - floor;
  const sample: PressSample = {
    body: load.body,
    side: load.body.at(-1) as Side,
    cap,
    post,
    position: xyz(position),
    depthMm: round(depth * 1000),
    forceN: round(Math.hypot(...load.forceN) * ratio),
    capErrorMm: deviation(face, expected, axis, [
      [0.03, 0.03, 0],
      [0.03, -0.03, 0],
      [-0.03, 0.03, 0.034],
    ]),
    postErrorMm: deviation(visual(post), rest, axis, [
      [0.09, 0.1, 0.04],
      [-0.09, -0.1, 0.13],
      [0.13, -height, 0.25],
      [-0.13, -height, -0.04],
    ]),
    penetrationMm: round(1000 * penetration),
    ...(active ? { tipErrorMm: round(tip.distanceTo(position) * 1000) } : {}),
  };
  return { ratio, sample };
}

/** Increase geometry coverage close to material contact without changing
 * the physical time step or creating synthetic force samples. */
export function contactGrid(fps: number, substeps: number) {
  return substeps * Math.min(12, Math.ceil(240 / (fps * substeps)));
}
export function fingerFrames(
  project: Project,
  contacts: import('./physicalModel').Contact[] | undefined,
  substeps: number,
) {
  const frames = new Set<number>(),
    grid = contactGrid(project.fps, substeps);
  const padding = Math.ceil(0.24 * project.fps);
  for (const c of contacts ?? [])
    if (c.marker || (project.physicalModel?.door && c.relativeTo === 'prop:door_lever')) {
      const a = Math.max(0, c.from - padding) * grid,
        b = Math.min(project.end, c.to + padding) * grid;
      for (let i = a; i <= b; i++) frames.add(i / grid);
    }
  return frames;
}
export function pressSummary(
  loads: ExternalLoad[],
  rows: Pick<Observation, 'presses' | 'frame'>[],
) {
  return loads.flatMap((load) => {
    if (!load.spring) return [];
    const { cap, post, origin, travelM } = load.spring;
    let peakForceN = -1,
      peakFrame = load.from,
      peakDepthMm = 0,
      maxTipErrorMm = 0,
      worstTipFrame = load.from,
      maxPlacementErrorMm = 0,
      maxPenetrationMm = 0;
    for (const row of rows) {
      const q = row.presses?.find((p) => p.cap === cap);
      if (!q) continue;
      if (q.forceN > peakForceN && row.frame >= load.from && row.frame <= load.to) {
        peakForceN = q.forceN;
        peakFrame = round(row.frame);
        peakDepthMm = q.depthMm;
      }
      if ((q.tipErrorMm ?? 0) > maxTipErrorMm) {
        maxTipErrorMm = q.tipErrorMm!;
        worstTipFrame = round(row.frame);
      }
      maxPlacementErrorMm = Math.max(maxPlacementErrorMm, q.capErrorMm, q.postErrorMm);
      maxPenetrationMm = Math.max(maxPenetrationMm, q.penetrationMm);
    }
    return [
      {
        body: load.body,
        side: load.body.at(-1) as Side,
        cap,
        post,
        origin,
        from: load.from,
        to: load.to,
        axis: xyz(new Vector3(...load.forceN).normalize().negate()),
        stiffnessNpm: round(Math.hypot(...load.forceN) / travelM),
        travelMm: round(travelM * 1000),
        peakFrame,
        peakDepthMm,
        peakForceN,
        maxTipErrorMm,
        worstTipFrame,
        maxPlacementErrorMm,
        maxPenetrationMm,
      },
    ];
  });
}

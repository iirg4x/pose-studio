import { Matrix4, MathUtils, Quaternion, Vector3 } from 'three';
import type { Project, V3 } from '../core/model';
import { extensionDeg, leverGrip } from './leverGrip';
import { obstacleDistance, orientation, round, xyz } from './contactGeometry';
import { doorMotion, doorIds, doorHeight, leverGripBasis, edgeSign, type Door } from './doorMotion';
import { propPlacement } from './payloadBox';
import type { MannyRig } from '../scene/rig';
import { hardware, leverSurface } from './leverSurface';

const scale = new Vector3(1, 1, 1);
type Transform = (name: string) => Matrix4;

function placement(actual: Matrix4, center: Vector3, rotation: Quaternion, points: V3[]) {
  let peak = 0;
  for (const pt of [[0, 0, 0] as V3, ...points]) {
    const point = new Vector3(...pt);
    const desired = point.clone().applyQuaternion(rotation).add(center);
    peak = Math.max(peak, point.applyMatrix4(actual).distanceTo(desired));
  }
  return 1000 * peak;
}
export function inspectDoor(p: Project, door: Door, rig: MannyRig) {
  const law = doorMotion(door, p.fps);
  const { side, widthM: w, touch, release } = door;
  const body = 'hand_' + side,
    sign = edgeSign(side);
  const { grip } = leverGrip(side);
  const hinge = law.hinge;
  const span = sign * w;
  const h = doorHeight;
  const leaf = {
    name: 'door',
    min: [Math.min(0, span) + 0.006, 0.01, -0.024] as V3,
    max: [Math.max(0, span) - 0.006, h - 0.005, 0.024] as V3,
  };
  const jambs = [-1, 1].map((j) => {
    const x = sign * (w / 2 + j * (w / 2 + 0.048));
    return {
      name: 'frame',
      min: [x - 0.046, 0, -0.081] as V3,
      max: [x + 0.046, h + 0.09, 0.081] as V3,
    };
  });
  return (f: number, transform: Transform, measure: boolean) => {
    const active = touch <= f && f <= release;
    if (!active && !measure) return {};
    const q = law.sample(f);
    const point = grip.clone().applyMatrix4(transform(body));
    const load = active ? { body, point, force: q.reaction, torque: new Vector3() } : undefined;
    if (!measure) return { load };
    const visual = (id: (typeof doorIds)[keyof typeof doorIds]) =>
      transform(id).clone().multiply(propPlacement(p.props![id]!));
    const panel = visual(doorIds.panel),
      handle = visual(doorIds.handle),
      frame = visual(doorIds.jamb);
    const leafErrorMm = placement(panel, hinge, q.motion, [
      [span, h, 0],
      [0, h, 0],
      [span, 0, 0],
    ]);
    const jambErrorMm = placement(frame, hinge, new Quaternion(), [
      [span, h, 0],
      [0, h, 0],
      [span, 0, 0],
    ]);
    const handleErrorMm = placement(handle, q.center, q.lever, [
      [-0.082, 0, 0],
      [0.082, 0, 0],
      [0, 0, 0.224],
    ]);
    const handError = point.distanceTo(new Vector3().setFromMatrixPosition(handle));
    const gripBasis = orientation(handle).multiply(leverGripBasis(side, extensionDeg));
    const palmFrame = new Matrix4()
      .compose(new Vector3().setFromMatrixPosition(handle), gripBasis, scale)
      .invert();
    const hand = leverSurface(rig, side, handle, palmFrame, active);
    const metal = hardware(handle, side);
    const local = panel.clone().invert(),
      post = frame.clone().invert();
    const clearance = (a: Vector3, b: Vector3, radius: number, bone: string) => {
      const x = a.clone().applyMatrix4(post),
        z = b.clone().applyMatrix4(post);
      return (
        Math.min(
          obstacleDistance(a.clone().applyMatrix4(local), b.clone().applyMatrix4(local), leaf),
          bone === body ? Infinity : metal(a, b),
          ...jambs.map((j) => obstacleDistance(x, z, j)),
        ) - radius
      );
    };
    // The hand capsule stops at the knuckles. Check distal fingers
    // independently, including the frame immediately after release.
    const fingers: string[] = [];
    let deepest = 0;
    for (const s of ['l', 'r'])
      for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
        const name = finger + '_03_' + s;
        const a = new Vector3().setFromMatrixPosition(transform(name));
        const b = new Vector3((s === 'l' ? 1 : -1) * 0.024, 0, 0).applyMatrix4(transform(name));
        const depth = -clearance(a, b, 0.008, 'hand_' + s);
        if (depth > deepest) {
          deepest = depth;
          fingers[0] = name;
        }
      }
    const sample = {
      frame: round(f),
      angleDeg: round(MathUtils.radToDeg(q.angle)),
      latchDeg: round(MathUtils.radToDeg(q.latch)),
      speedRadS: round(q.speed),
      pushN: round(q.pushN),
      downN: round(q.downN),
      torqueNm: round(q.torqueNm),
      reactionN: xyz(q.reaction),
      handle: xyz(q.center),
      leafErrorMm: round(leafErrorMm),
      jambErrorMm: round(jambErrorMm),
      handleErrorMm: round(handleErrorMm),
      hand: body,
      ...(active ? { errorMm: round(handError * 1000), gripGapMm: round(1000 * hand.gap) } : {}),
      skinPenetrationMm: round(1000 * hand.penetration),
      nearestBone: hand.bone,
      ...(deepest > 0 ? { finger: fingers[0], penetrationMm: round(deepest * 1000) } : {}),
    };
    return { load, sample, clearance };
  };
}
export type DoorSample = NonNullable<ReturnType<ReturnType<typeof inspectDoor>>['sample']>;
export function doorSummary(p: Project, door: Door, rows: DoorSample[]) {
  const law = doorMotion(door, p.fps);
  const peak = (fn: (r: DoorSample) => number) => {
    const best = rows.reduce((a, b) => (fn(a) > fn(b) ? a : b));
    return { frame: best.frame, value: round(fn(best)) };
  };
  return {
    ...door,
    inertiaKgM2: round(law.inertia),
    hingeFrictionNm: round(law.dryNm),
    hingeDampingNms: round(law.dampingNms),
    latchSpringNmPerRad: law.latchSpring,
    stopFrame: round(law.stopFrame),
    releaseSpeedRadS: round(law.releaseSpeed),
    releaseHandleMps: round(law.releaseHandleMps),
    releaseAngleDeg: round(MathUtils.radToDeg(law.sample(door.release).angle)),
    finalAngleDeg: rows.at(-1)!.angleDeg,
    peakPushN: peak((q) => q.pushN),
    peakLeverN: peak((q) => q.downN),
    peakHandErrorMm: peak((q) => q.errorMm ?? -1),
    peakSkinPenetrationMm: peak((q) => q.skinPenetrationMm),
    peakGripGapMm: peak((q) => q.gripGapMm ?? -1),
    peakPlacementErrorMm: peak((q) => Math.max(q.handleErrorMm, q.leafErrorMm, q.jambErrorMm)),
    contactSamples: rows.filter((q) => q.errorMm !== undefined).length,
  };
}

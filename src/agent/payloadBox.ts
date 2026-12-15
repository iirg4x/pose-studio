import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { orientation, position, obstacleDistance } from './contactGeometry';
import type { Obstacle, Payload } from './physicalModel';
import type { PropAsset } from '../core/assets';
import type { V3 } from '../core/model';

const worldAxes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
function halfAxes(orientation: Quaternion, size: V3) {
  return worldAxes.map((q, i) =>
    q
      .clone()
      .applyQuaternion(orientation)
      .multiplyScalar(0.5 * size[i]),
  ) as [Vector3, Vector3, Vector3];
}
/** Same local placement as the editor's ProjectProps. */
export function propPlacement(a: PropAsset) {
  const rotation = new Euler(...(a.rotation.map(MathUtils.degToRad) as V3));
  return new Matrix4().compose(
    new Vector3(...a.offset),
    new Quaternion().setFromEuler(rotation),
    new Vector3().setScalar(a.scale),
  );
}
// A hand-origin attachment is not proof of a closed grasp. Measure the
// phalanges in the rail frame. The proximal link should pass under the
// handle and the distal joint should curl back up on the opposite side.
// Check the two best supporting fingers. This is a geometric proxy, not
// an estimate of skin pressure, muscle strength or a fingertip force.
function gripGap(
  frame: Matrix4,
  hand: string,
  h: NonNullable<NonNullable<Payload['box']>['handle']>,
  transform: (name: string) => Matrix4,
) {
  const side = hand.slice(-1),
    inside = side === 'r' ? 1 : -1;
  const gap = ['index', 'middle', 'ring', 'pinky'].map((name) => {
    const at = (j: number) => position(transform(name + '_0' + j + '_' + side)).applyMatrix4(frame);
    const a = at(1),
      b = at(2),
      c = at(3);
    const d = b.clone().sub(a);
    const t = MathUtils.clamp(
      -(a.x * d.x + a.y * d.y) / Math.max(1e-12, d.x * d.x + d.y * d.y),
      0,
      1,
    );
    const u = a.clone().addScaledVector(d, t);
    const contact = Math.hypot(u.x, u.y, Math.max(0, Math.abs(u.z) - 0.5 * h.spanM));
    return Math.max(
      0,
      contact - h.radiusM - 0.009,
      u.y + h.radiusM,
      inside * a.x + h.radiusM,
      h.radiusM - inside * c.x,
      -c.y - h.radiusM,
    );
  });
  return gap.sort((a, b) => a - b)[1];
}
export function payloadPose(
  p: Payload,
  transform: (name: string) => Matrix4,
  inspect = false,
  asset?: PropAsset,
) {
  const m = transform(p.body);
  const center = p.offset ? new Vector3(...p.offset).applyMatrix4(m) : position(m);
  if (!p.box) return { center };
  const rotation = orientation(m);
  if (p.box.rotation) rotation.multiply(new Quaternion(...p.box.rotation).normalize());
  const axes = halfAxes(rotation, p.box.sizeM);
  const vertical = axes.reduce((sum, q) => sum + Math.abs(q.y), 0);
  let mismatch = 0;
  if (inspect && p.box.prop) {
    // A moved or detached case must not keep passing the hand-load audit.
    // Check all material corners so rotation about the centre counts too.
    const actual = transform(p.box.prop).clone();
    if (asset) actual.multiply(propPlacement(asset));
    for (let i = 0; i < 8; i++) {
      const sign = (k: number) => (i & (1 << k) ? 1 : -1);
      const want = center.clone(),
        corner = new Vector3();
      for (let k = 0; k < 3; k++) {
        want.addScaledVector(axes[k], sign(k));
        corner.setComponent(k, 0.5 * p.box.sizeM[k] * sign(k));
      }
      mismatch = Math.max(mismatch, want.distanceTo(corner.applyMatrix4(actual)));
    }
  }
  const handle = p.box.handle;
  const grip =
    handle && inspect
      ? gripGap(
          new Matrix4()
            .compose(
              new Vector3(...handle.center).applyQuaternion(rotation).add(center),
              rotation,
              new Vector3(1, 1, 1),
            )
            .invert(),
          p.body,
          handle,
          transform,
        )
      : undefined;
  return {
    center,
    axes,
    box: {
      center,
      axes,
      rotation,
      massKg: p.massKg,
      size: p.box.sizeM,
      bottom: center.y - vertical,
      mismatch,
      grip,
      prop: p.box.prop,
      body: p.body,
    },
  };
}
export type LoadBox = NonNullable<ReturnType<typeof payloadPose>['box']>;

export function capsuleGap(box: LoadBox, a: Vector3, b: Vector3) {
  const inv = box.rotation.clone().invert();
  const local = (v: Vector3) => v.clone().sub(box.center).applyQuaternion(inv);
  const h = new Vector3(...box.size).multiplyScalar(0.5);
  return obstacleDistance(local(a), local(b), {
    name: 'load',
    max: h.toArray(),
    min: h.negate().toArray(),
  });
}

// The six face normals and nine pairwise edge products form a separating
// set for two boxes. Positive returned depth is their least penetration.
export function boxDepth(a: Pick<LoadBox, 'axes' | 'center'>, b: Pick<LoadBox, 'axes' | 'center'>) {
  const offset = a.center.clone().sub(b.center);
  const unit = (v: Vector3) => v.clone().normalize();
  const x = a.axes.map(unit),
    y = b.axes.map(unit);
  const axes = [...x, ...y, ...x.flatMap((p) => y.map((q) => p.clone().cross(q)))];
  let depth = Infinity;
  const both = [...a.axes, ...b.axes];
  for (const axis of axes) {
    if (axis.lengthSq() < 1e-14) continue;
    axis.normalize();
    const span = both.reduce((sum, v) => sum + Math.abs(v.dot(axis)), 0);
    depth = Math.min(depth, span - Math.abs(offset.dot(axis)));
    if (depth <= 0) break;
  }
  return depth;
}

export function obstacleOverlap(box: LoadBox, o: Obstacle) {
  if ('radius' in o) {
    const center = new Vector3(...o.center);
    return o.radius - capsuleGap(box, center, center);
  }
  const min = new Vector3(...o.min),
    max = new Vector3(...o.max);
  return boxDepth(box, {
    center: min.clone().lerp(max, 0.5),
    axes: halfAxes(new Quaternion(), max.sub(min).toArray()),
  });
}

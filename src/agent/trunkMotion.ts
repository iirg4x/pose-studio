import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { round } from './contactGeometry';

const { degToRad, radToDeg } = MathUtils;
const horizontalAxis = new Vector3(0, 1, 0);

// Resolve the shoulder line without inventing a pitch from arm swing.
// Use the same navigation frame for the pelvis, rib cage and head.
export function trunkFrame(
  rootYaw: number,
  head: Quaternion,
  ribs: Quaternion,
  pelvis: Quaternion,
  across: Vector3,
) {
  const forward = new Quaternion().setFromAxisAngle(horizontalAxis, -degToRad(rootYaw));
  const relative = (q: Quaternion) => forward.clone().multiply(q).normalize();
  const shoulders = new Quaternion().setFromEuler(
    new Euler(
      0,
      Math.atan2(-across.z, across.x),
      Math.atan2(across.y, Math.hypot(across.x, across.z)),
      'YXZ',
    ),
  );
  return {
    head: relative(head),
    ribs: relative(ribs),
    pelvis: relative(pelvis),
    shoulders: relative(shoulders),
  };
}
type Region = keyof ReturnType<typeof trunkFrame>;
type Sample = { frame: number; trunk: ReturnType<typeof trunkFrame> };

// Rotation vector in the shared travel frame. q and -q represent the
// same orientation. Crossing north or a quaternion sign must not cause
// a spurious jerk. Euler angles are used only to report excursions.
function change(a: Quaternion, b: Quaternion) {
  const q = b.clone().multiply(a.clone().invert());
  const axis = new Vector3(q.x, q.y, q.z);
  const s = axis.length();
  if (!s) return axis;
  return axis.multiplyScalar(
    (Math.sign(q.w || 1) * radToDeg(2 * Math.atan2(s, Math.abs(q.w)))) / s,
  );
}

export function trunkMotion(rows: Sample[], fps: number, dt: number, periodic: boolean) {
  const n = rows.length - 1;
  const h = Math.max(1, Math.min(Math.floor(n / 2), Math.round(0.025 * fps * dt)));
  const hz = (fps * dt) / h;
  const wrap = (i: number) => (periodic ? MathUtils.euclideanModulo(i, n) : i);
  const one = (key: Region) => {
    let minYaw = Infinity,
      maxYaw = -Infinity,
      minBank = Infinity,
      maxBank = -Infinity;
    let yaw = 0,
      bank = 0;
    let fast = -1,
      sharp = -1,
      fastAt = 0,
      sharpAt = 0,
      total = 0,
      samples = 0;
    const angle = (v: number, prior: number) =>
      prior + MathUtils.euclideanModulo(radToDeg(v) - prior + 180, 360) - 180;
    const at = (j: number) => rows[wrap(j)].trunk[key];
    for (let i = 0; i <= n; i++) {
      const q = rows[i].trunk[key];
      const a = new Euler().setFromQuaternion(q, 'YXZ');
      yaw = angle(a.y, yaw);
      bank = angle(a.z, bank);
      minYaw = Math.min(minYaw, yaw);
      maxYaw = Math.max(maxYaw, yaw);
      minBank = Math.min(minBank, bank);
      maxBank = Math.max(maxBank, bank);
      if (periodic ? i === n : i < h || i + h > n) continue;
      const previous = change(at(i - h), q),
        next = change(q, at(i + h));
      const speed = previous.clone().add(next).length() * hz * 0.5;
      const acceleration = next.sub(previous).length() * hz * hz;
      if (speed > fast) {
        fast = speed;
        fastAt = i;
      }
      if (acceleration > sharp) {
        sharp = acceleration;
        sharpAt = i;
      }
      total += acceleration ** 2;
      samples++;
    }
    return {
      yawRangeDeg: round(maxYaw - minYaw),
      rollRangeDeg: round(maxBank - minBank),
      peakSpeed: samples ? { frame: round(rows[fastAt].frame), degPerSec: round(fast) } : null,
      peakAcceleration: samples
        ? { frame: round(rows[sharpAt].frame), degPerSec2: round(sharp) }
        : null,
      rmsDegPerSec2: samples ? round(Math.sqrt(total / samples)) : null,
    };
  };
  return {
    reference: 'rootHeading',
    halfWindowMs: round(1000 / hz),
    periodic,
    head: one('head'),
    shoulders: one('shoulders'),
    ribs: one('ribs'),
    pelvis: one('pelvis'),
  };
}

import { Euler, MathUtils, Quaternion, Vector3 } from 'three';

const { clamp, lerp } = MathUtils;
type Leg = { thigh: Vector3; ankle: Vector3; knee: Vector3; span: number };

// Normalised recovery measured from a forward running cycle. The boot first
// leaves the ground behind the hip. It clears the opposite shin as the heel
// folds, then returns to the next footprint before accepting any weight.
export function recovery(t: number) {
  t = clamp(t, 0, 1);
  const peak = 0.546;
  const u = t <= peak ? t / peak : (1 - t) / (1 - peak);
  return u * u * (3 - 2 * u);
}

/** A swing is bounded by two distinct pressure events. Flights that start or
 * finish off the ends of a linear take have insufficient data for a new path. */
export function swings(pressure: number[], loop: boolean) {
  const n = pressure.length;
  const grounded: number[] = [];
  pressure.forEach((v, i) => {
    if (v > 1e-5) grounded.push(i);
  });
  const out: ({ from: number; to: number; phase: number } | null)[] = pressure.map(() => null);
  if (!grounded.length || grounded.length === n) return out;
  if (loop) grounded.push(grounded[0] + n);
  for (let k = 1; k < grounded.length; k++) {
    const a = grounded[k - 1],
      b = grounded[k];
    for (let f = a + 1; f < b; f++)
      out[f % n] = { from: a % n, to: b % n, phase: (f - a) / (b - a) };
  }
  return out;
}

export function sweep(
  leg: Leg,
  from: number,
  to: number,
  phase: number,
  width: number,
  sign: number,
  bodyOffset: number,
  strength: number,
) {
  const arc = recovery(phase);
  // Allow extra space for a heavier assembly tipping toward the other leg.
  // Existing wider steps win. Preserve the original sole height and heading.
  const margin = clamp(-sign * bodyOffset, -0.08 * width, 0.1 * width);
  const base = lerp(from, to, MathUtils.smoothstep(phase, 0, 1));
  const desired = base + sign * arc * (0.424 * width + margin);
  const attainable = Math.sqrt(
    Math.max(
      0,
      (leg.span * 0.996) ** 2 - (leg.thigh.y - leg.ankle.y) ** 2 - (leg.thigh.z - leg.ankle.z) ** 2,
    ),
  );
  const delta = Math.max(0, sign * (desired - leg.ankle.x));
  const room = Math.max(0, attainable + sign * (leg.thigh.x - leg.ankle.x));
  return sign * Math.min(delta * strength, room, 0.19 * leg.span);
}

/** Keep the new pole on the authored side of the hip-to-ankle line. Rotate
 * the bend plane about that line. The steel links retain their rest lengths. */
export function kneePole(
  leg: Leg,
  phase: number,
  width: number,
  sign: number,
  bodyOffset: number,
  strength: number,
) {
  const { thigh, ankle, knee } = leg;
  const axis = ankle.clone().sub(thigh).normalize();
  const mid = thigh.clone().addScaledVector(axis, knee.clone().sub(thigh).dot(axis));
  const radial = knee.clone().sub(mid);
  if (radial.length() < 1e-5 || axis.lengthSq() < 0.5) return;
  const sideways = new Vector3(1, 0, 0).addScaledVector(axis, -axis.x);
  if (sideways.lengthSq() < 1e-4) return;
  const radius = radial.length();
  const out = sideways.normalize();
  const front = radial.clone().addScaledVector(out, -radial.dot(out));
  if (front.lengthSq() < 1e-9) return;
  const arc = recovery(phase);
  const target =
    lerp(thigh.x, ankle.x, 0.47) +
    sign * width * (0.048 + 0.176 * arc) +
    clamp(bodyOffset, -0.08 * width, 0.08 * width) * (1 - 0.6 * arc);
  const lateral = clamp((target - mid.x) / (radius * out.x), -0.76, 0.76);
  const aim = front
    .normalize()
    .multiplyScalar(Math.sqrt(1 - lateral * lateral))
    .addScaledVector(out, lateral);
  const direction = radial
    .normalize()
    .lerp(aim, clamp(strength * 0.94, 0, 1))
    .normalize();
  return mid.addScaledVector(direction, leg.span * 0.88);
}

export type Soles = Record<'l' | 'r', [number, number, number][]>;
export function soleVertices(footprints: Soles | undefined, run: boolean) {
  if (footprints === undefined) return;
  if (
    !run ||
    !footprints ||
    typeof footprints !== 'object' ||
    Object.keys(footprints).length !== 2 ||
    ![footprints.l, footprints.r].every(
      (list) =>
        Array.isArray(list) &&
        list.length >= 4 &&
        list.length <= 512 &&
        list.every(
          (point) =>
            Array.isArray(point) &&
            point.length === 3 &&
            point.every((v) => Number.isFinite(v) && Math.abs(v) <= 5),
        ),
    )
  )
    throw Error('Running soles need 4 to 512 finite rest-space XYZ offsets for each ankle.');
  const make = (points: Soles['l']) => points.map((v) => new Vector3(...v));
  return [make(footprints.l), make(footprints.r)];
}

export function stances(contacts: number[], loop: boolean) {
  const n = contacts.length,
    result = contacts.map(() => -1);
  const start = loop ? contacts.findIndex((v) => v <= 1e-5) : 0;
  if (start < 0) return result;
  let at = 0;
  for (let i = 0; i <= n; i++) {
    if (i < n && contacts[(i + start) % n] > 1e-5) continue;
    for (let j = at; j < i; j++)
      result[(j + start) % n] = i - at === 1 ? 0.4 : (j - at) / (i - at - 1);
    at = i + 1;
  }
  return result;
}

// C1 interpolation with bounded tangents at the heel and toe reversals.
function profile(points: number[], t: number) {
  const x = clamp(t, 0, 1) * (points.length - 1);
  const i = Math.min(Math.floor(x), points.length - 2),
    v = x - i;
  const slope = (k: number) => {
    if (k <= 0) return points[1] - points[0];
    if (k >= points.length - 1) return points[k] - points[k - 1];
    const a = points[k] - points[k - 1],
      b = points[k + 1] - points[k];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  return (
    lerp(points[i], points[i + 1], v * v * (3 - 2 * v)) +
    v * (1 - v) * ((1 - v) * slope(i) - v * slope(i + 1))
  );
}

function lowest(q: Quaternion, sole: Vector3[]) {
  let y = Infinity,
    vertex = sole[0];
  const a = new Vector3();
  for (const point of sole) {
    const h = a.copy(point).applyQuaternion(q).y;
    if (h < y) {
      y = h;
      vertex = point;
    }
  }
  return { y, vertex };
}

/** Integrate a rigid rocker over the supporting edges of a convex sole.
 * The lowest material point has zero ground-relative tangential speed.
 * A single fixed ankle pivot produces visible skating on a bevel. */
export function rocker(q: Quaternion, base: Quaternion, sole: Vector3[]) {
  const result = new Vector3();
  const count = Math.max(1, Math.ceil(q.angleTo(base) / 0.01));
  let before = base;
  for (let i = 0; i < count; i++) {
    const middle = base.clone().slerp(q, (i + 0.5) / count);
    const after = base.clone().slerp(q, (i + 1) / count);
    const { vertex } = lowest(middle, sole);
    result.add(vertex.clone().applyQuaternion(before)).sub(vertex.clone().applyQuaternion(after));
    before = after;
  }
  result.y = lowest(base, sole).y - lowest(q, sole).y;
  return result;
}

export function ankleRoll(
  current: Quaternion,
  stance: number,
  swing: number | undefined,
  sign: number,
  crossing: number,
  strength: number,
  sole: Vector3[] | undefined,
) {
  if (swing === undefined && (!sole || stance < 0)) return;
  const chart = new Euler().setFromQuaternion(current, 'YZX');
  const radians = MathUtils.degToRad;
  let bank: number,
    pitch: number,
    yaw = chart.y;
  // The recovery curve passes through vertical. Work in the boot's heading
  // frame before pitching to avoid a 180-degree heading flip at that point.
  if (swing !== undefined) {
    const arc = recovery(swing);
    pitch = profile([24, 43, 63, 79, 89, 96, 100, 98, 79, 46, 15, -5, -17, -12], swing);
    // The shin turns out in recovery and the toes align on approach.
    const effort = clamp(crossing, -1, 1);
    yaw += radians(arc * (sign * (9.3 - 8.5 * swing) + effort * 4.1));
    bank = sign * profile([-1, -3, -6, -5.4, -2.8, 1.4, 3.7, 1.1, -1.8], swing);
  } else {
    pitch = profile([-12, -3, 0, 3, 9, 24], stance);
    bank = sign * profile([-1.8, -0.6, 0, 0, 0.35, -1], stance);
  }
  const desired = new Quaternion().setFromEuler(
    new Euler(radians(pitch), yaw, radians(bank), 'YZX'),
  );
  // Without footprint data, join continuously to the untouched ground keys.
  const keep = sole ? 1 : MathUtils.smoothstep(Math.min(swing!, 1 - swing!), 0, 0.18);
  const target = current.clone().slerp(desired, clamp(strength * keep, 0, 1));
  const shift = new Vector3();
  if (sole) {
    if (swing === undefined) {
      const base = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), chart.y);
      shift.copy(rocker(target, base, sole)).sub(rocker(current, base, sole));
    } else {
      // Preserve heel and toe clearance if the new orientation lowers the sole.
      shift.y = Math.max(0, lowest(current, sole).y - lowest(target, sole).y);
    }
  }
  return { delta: target.multiply(current.clone().invert()), shift };
}

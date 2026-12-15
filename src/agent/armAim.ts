import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { V3 } from '../core/model';
import type { MannyRig } from '../scene/rig';
import { orientation, position } from './contactGeometry';
import type { Side } from './physicalModel';

const up = new Vector3(0, 1, 0);
const { clamp, degToRad } = MathUtils;
const unit = (a: Vector3, b: Vector3) => b.clone().sub(a).normalize();
const spin = (axis: Vector3, a: number) => new Quaternion().setFromAxisAngle(axis, a);
const delta = (a: Quaternion, b: Quaternion) => a.clone().invert().multiply(b).normalize();

// A primary direction and a measured plane remove the roll ambiguity.
// The second vector only supplies its component normal to the first.
function axes(x: Vector3, y: Vector3) {
  const z = x.clone().cross(y);
  if (z.lengthSq() < 1e-8) throw Error('Degenerate arm plane. Change the hand target.');
  z.normalize();
  return new Quaternion()
    .setFromRotationMatrix(new Matrix4().makeBasis(x, z.clone().cross(x), z))
    .normalize();
}
export function palmNormal(at: (k: string) => Vector3, side: Side) {
  const along = unit(at('hand_' + side), at('middle_01_' + side));
  const across = unit(at('pinky_01_' + side), at('index_01_' + side));
  return across
    .cross(along)
    .normalize()
    .multiplyScalar(side === 'r' ? 1 : -1);
}

export const pointedGrip = [0.28, -0.14, 0.44, 0.55, 0.64];
// Centre of the distal pad on the bundled skinned index. Measured in
// the frame of index_03. The bind axes are mirrored between hands.
export function indexPad(side: Side): V3 {
  const sign = side === 'l' ? 1 : -1;
  return [sign * 0.02875, sign * 0.00025, 0];
}
export const openGrip = [-0.12, -0.125, -0.115, -0.087, -0.06];

/** Calibrate the actual arm and metacarpals. The local shoulder and elbow
 * frames differ between sides. Use their own bind directions throughout. */
export function armAim(rig: MannyRig, side: Side) {
  const sign = side === 'l' ? 1 : -1;
  const name = (stem: string) => stem + '_' + side;
  const rest = (stem: string) => rig.rest.get(name(stem))!;
  const pt = (stem: string) => position(rest(stem).world);
  const bind = (stem: string) => orientation(rest(stem).world);
  const bp = pt('upperarm'),
    elbow = pt('lowerarm'),
    wrist = pt('hand');
  const a = unit(bp, elbow),
    b = unit(elbow, wrist);
  const foreLength = wrist.distanceTo(elbow),
    upperLength = elbow.distanceTo(bp);
  const hinge = a.clone().cross(b).normalize(),
    initialBend = a.angleTo(b);
  const start = axes(a, hinge).invert();
  const palm = palmNormal((k) => position(rig.rest.get(k)!.world), side);
  const finger = unit(wrist, pt('middle_01'));
  const index = pt('index_01').sub(wrist);
  // Account for the finger's bind curl and the requested grip. Aim
  // along the two visible index links instead of using the wrist axis.
  const curl = (k: number) => spin(new Vector3(0, 0, 1), pointedGrip[1] * k);
  const proximal = bind('index_01').multiply(curl(1.15));
  const middle = proximal.clone().multiply(rest('index_02').q).multiply(curl(1.5));
  const distal = middle.clone().multiply(rest('index_03').q).multiply(curl(1.05));
  const ray = rest('index_02')
    .p.clone()
    .applyQuaternion(proximal)
    .add(rest('index_03').p.clone().applyQuaternion(middle));
  const tip = index
    .clone()
    .add(ray)
    .add(new Vector3(...indexPad(side)).applyQuaternion(distal));
  ray.normalize();
  const waveHand = axes(finger, palm).invert(),
    pointHand = axes(ray, palm).invert();
  const local = (bone: string, q: Quaternion) => {
    const basis = bind(bone);
    return basis.clone().invert().multiply(q).multiply(basis).normalize();
  };

  return (
    style: 'wave' | 'point' | 'press' | 'grip',
    parent: Quaternion,
    source: Vector3,
    heading: Vector3,
    mark: Vector3,
    sweep: number,
    flick: number,
    grip?: {
      offset: Vector3;
      world: Quaternion;
      protractDeg?: number;
      elbowOut?: number;
      softReachM?: number;
    },
  ) => {
    const wave = style === 'wave';
    const gaze = unit(source, mark);
    const flat = gaze.clone().setY(0).normalize();
    const aim = heading
      .clone()
      .lerp(flat, wave ? 0.5 : 0.8)
      .normalize();
    const out = up.clone().cross(aim).normalize().multiplyScalar(sign);
    const toward = up.clone().cross(heading).multiplyScalar(sign);
    // Elevate and protract the shoulder, then solve the arm relative
    // to the moving shoulder socket. Keep the original collar length.
    const lift = degToRad(wave ? 8 : 4);
    const raise = spin(heading, sign * lift).premultiply(
      spin(up, -sign * degToRad(grip?.protractDeg ?? (wave ? 5 : 9))),
    );
    const collar = raise.clone().multiply(parent);
    const offset = bp.clone().sub(pt('clavicle')).applyQuaternion(collar);
    const joint = source.clone().add(offset);
    const direction = unit(joint, mark);
    const plane = out
      .clone()
      .multiplyScalar(0.44)
      .addScaledVector(up, -1)
      .projectOnPlane(direction)
      .normalize();
    let u = wave
      ? out
          .clone()
          .multiplyScalar(0.64 + 0.08 * sweep)
          .addScaledVector(aim, 0.63)
          .addScaledVector(up, -0.48 - 0.035 * sweep)
          .normalize()
      : direction.clone().addScaledVector(plane, 0.24).normalize();
    let v = wave
      ? up
          .clone()
          .addScaledVector(aim, 0.32 + 0.045 * flick)
          .addScaledVector(out, 0.04 + 0.34 * sweep)
          .normalize()
      : direction.clone().addScaledVector(plane, -0.21).normalize();
    let touch: Quaternion | undefined;
    if (style === 'press' || style === 'grip') {
      // Locate the wrist behind the actual pad, then solve the two
      // links in a plane biased down and away from the body. A shorter
      // reach brings the forearm up into the pointing direction.
      const close = clamp((0.79 - joint.distanceTo(mark)) / 0.23, 0, 1);
      const ray = direction
        .clone()
        .addScaledVector(up, 0.15 + 0.36 * close)
        .addScaledVector(out, -0.1)
        .normalize();
      const palmar = toward.clone().multiplyScalar(-0.68).addScaledVector(up, -0.74).normalize();
      touch = grip
        ? grip.world.clone().multiply(bind('hand').invert())
        : axes(ray, palmar).multiply(pointHand);
      const contact = grip
        ? grip.offset.clone().applyQuaternion(grip.world)
        : tip.clone().applyQuaternion(touch);
      const armTarget = mark.clone().sub(contact).sub(joint);
      let distance = clamp(
        armTarget.length(),
        Math.abs(upperLength - foreLength) + 0.035,
        upperLength + foreLength - 0.004,
      );
      // Once the object is free, ease into extension. Hard clipping at
      // full reach causes a velocity jump when the elbow hits its stop.
      // tanh matches position, velocity and acceleration at the join.
      const width = grip?.softReachM ?? 0;
      const start = upperLength + foreLength - 0.004 - width;
      if (width > 0 && armTarget.length() > start)
        distance = start + width * Math.tanh((armTarget.length() - start) / width);
      const reach = armTarget.normalize();
      const pole = out
        .clone()
        .multiplyScalar(grip?.elbowOut ?? 0.54)
        .addScaledVector(up, -1)
        .projectOnPlane(reach)
        .normalize();
      const cosine = clamp(
        (upperLength ** 2 + distance ** 2 - foreLength ** 2) / (2 * upperLength * distance),
        -1,
        1,
      );
      u = reach
        .clone()
        .multiplyScalar(cosine)
        .addScaledVector(pole, Math.sqrt(1 - cosine ** 2))
        .normalize();
      v = reach.clone().multiplyScalar(distance).addScaledVector(u, -upperLength).normalize();
    }
    const dest = joint.clone().addScaledVector(u, upperLength).addScaledVector(v, foreLength);
    const n = u.clone().cross(v).normalize();
    const arm = axes(u, n).multiply(start);
    const fore = spin(n, u.angleTo(v) - initialBend).multiply(arm);
    let hand: Quaternion;
    if (touch) hand = touch;
    else if (wave) {
      const front = unit(dest, mark);
      const along = up
        .clone()
        .addScaledVector(out, 0.34 * sweep + 0.25 * flick)
        .projectOnPlane(front)
        .normalize();
      hand = axes(along, front).multiply(waveHand);
    } else {
      const normal = toward.clone().multiplyScalar(-0.55).addScaledVector(up, -0.84).normalize();
      let lead = dest;
      hand = new Quaternion();
      for (let i = 0; i < 4; i++) {
        hand.copy(axes(unit(lead, mark), normal)).multiply(pointHand);
        lead = dest.clone().add(index.clone().applyQuaternion(hand));
      }
    }
    // Pronation is distributed through the forearm. Keep wrist roll for
    // the small residual instead of forcing the whole turn into the hand.
    const normal = (q: Quaternion) => palm.clone().applyQuaternion(q).projectOnPlane(v).normalize();
    const from = normal(fore),
      to = normal(hand);
    const roll = Math.atan2(v.dot(from.clone().cross(to)), from.dot(to));
    fore.premultiply(spin(v, clamp(0.86 * roll, -1.54, 1.54)));
    return [
      local('clavicle', delta(parent, collar)),
      local('upperarm', delta(collar, arm)),
      local('lowerarm', delta(arm, fore)),
      local('hand', delta(fore, hand)),
    ];
  };
}

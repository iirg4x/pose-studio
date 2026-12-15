import { MathUtils, Quaternion, SkinnedMesh, Vector3 } from 'three';
import { skinWeightFor } from '../scene/skinInfluences';
import { skinPoints, surfaceSeparation } from './actorSurface';
import { orientation, position, round } from './contactGeometry';
import type { ActorBody } from './actorBody';
import { sides, type Side } from './physicalModel';

/** The default examples have two separate hands on one mesh. Enclose
 * each hand (including its fingers) and the trousers plus belt by their
 * skinned points. A positive support gap also separates all triangles. */
export function handSurfaces(meshes: SkinnedMesh[]) {
  const part = (prefix: string) => {
    const m = meshes.find((o) => o.visible && o.name.startsWith(prefix));
    if (!m) throw Error('Missing character mesh ' + prefix);
    return m;
  };
  const hands = part('05_Hand_');
  const sideOf = (id: number) => {
    const left = skinWeightFor(hands, id, (n) => n.startsWith('RigL'));
    const right = skinWeightFor(hands, id, (n) => n.startsWith('RigR'));
    if (Math.max(left, right) < 0.9999) throw Error('Unassigned hand vertex.');
    return left > right ? 'l' : 'r';
  };
  const index = hands.geometry.index;
  const at = (i: number) => sideOf(index ? index.getX(i) : i);
  for (let i = 0; i < (index?.count ?? hands.geometry.attributes.position.count); i += 3) {
    if (at(i) !== at(i + 1) || at(i) !== at(i + 2)) throw Error('Hand triangle spans both arms.');
  }
  const reader = (m: SkinnedMesh, side?: Side) => {
    const fill = skinPoints(m, side ? (id) => sideOf(id) === side : undefined);
    const points: Vector3[] = [];
    fill(points);
    return { points, update: () => fill(points) };
  };
  const l = reader(hands, 'l'),
    r = reader(hands, 'r');
  const legs = reader(part('03_Bottom_')),
    belt = reader(part('06_Belt_'));
  const surface = { l: l.points, r: r.points, clothing: legs.points.concat(belt.points) };
  return () => {
    l.update();
    r.update();
    legs.update();
    belt.update();
    return surface;
  };
}

/** Calibrate shoulder abduction to the widest part of the swing once
 * per arm. Solving each frame independently would make the hands jerk
 * out at every pass. Only the hanging part of the arc is adjusted. */
export function fitHands(
  body: ActorBody,
  headings: Quaternion[],
  display: (index: number) => void,
) {
  const { target, mapping } = body;
  const skin = handSurfaces(
    target.meshes.filter((m): m is SkinnedMesh => m instanceof SkinnedMesh),
  );
  const arm = (s: Side) => {
    const bone = (name: string) => target.bones.get(mapping[name + '_' + s])!;
    const upper = bone('upperarm'),
      elbow = bone('lowerarm'),
      wrist = bone('hand');
    const base = () => position(upper.matrixWorld);
    const length =
      base().distanceTo(position(elbow.matrixWorld)) +
      position(elbow.matrixWorld).distanceTo(position(wrist.matrixWorld));
    const axis = (i: number) =>
      new Vector3(0, 0, s === 'l' ? 1 : -1).applyQuaternion(headings[i]).setY(0).normalize();
    const blend = () =>
      MathUtils.smoothstep((base().y - position(wrist.matrixWorld).y) / length, 0.35, 0.8);
    let degrees = 0;
    const trial: Vector3[] = [];
    const aim = 0.008;
    function fit(i: number, hand: Vector3[], clothing: Vector3[]) {
      const weight = blend();
      if (!weight || degrees >= 12) return;
      const pivot = base(),
        pole = axis(i);
      const clear = (value: number) => {
        const q = new Quaternion().setFromAxisAngle(pole, MathUtils.degToRad(value * weight));
        hand.forEach((p, k) =>
          (trial[k] ??= new Vector3()).copy(p).sub(pivot).applyQuaternion(q).add(pivot),
        );
        return surfaceSeparation(trial, clothing, aim) >= aim;
      };
      if (clear(degrees)) return;
      // Restrict this to a small correction. If the pose is a reach
      // through clothing the playback audit will flag it for the agent.
      let high = degrees;
      do high = Math.min(high + 1, 12);
      while (high < 12 && !clear(high));
      if (high === 12 && !clear(high)) return;
      let low = Math.max(degrees, high - 1);
      for (let j = 0; j < 6; j++) {
        const middle = (high + low) / 2;
        if (clear(middle)) high = middle;
        else low = middle;
      }
      degrees = high;
    }
    function apply(i: number) {
      if (!degrees) return;
      const q = new Quaternion().setFromAxisAngle(
        axis(i).applyQuaternion(orientation(upper.parent!.matrixWorld).invert()),
        MathUtils.degToRad(degrees * blend()),
      );
      upper.quaternion.premultiply(q).normalize();
      upper.updateMatrixWorld(true);
    }
    return {
      fit,
      apply,
      get degrees() {
        return round(degrees);
      },
    };
  };
  const arms = { l: arm('l'), r: arm('r') };
  for (let i = 0; i < headings.length; i++) {
    display(i);
    const skinAt = skin();
    for (const s of sides) arms[s].fit(i, skinAt[s], skinAt.clothing);
  }
  return {
    apply(i: number) {
      for (const s of sides) arms[s].apply(i);
    },
    shoulderAdjustmentDeg: { l: arms.l.degrees, r: arms.r.degrees },
  };
}

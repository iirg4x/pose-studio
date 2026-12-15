import { Bone, MathUtils, Quaternion, SkinnedMesh, Vector3 } from 'three';
import { autoMapBones, defaultHiddenMeshes } from '../core/retarget';
import { RetargetRig } from '../scene/RetargetRig';
import { skinWeightFor } from '../scene/skinInfluences';
import { skinPoints } from './actorSurface';
import { orientation, position } from './contactGeometry';
import type { LegFrame } from './actorFoot';
import { parseBody } from './headless';
import { hinge } from './physics';
import type { PoseSampler } from './poseSampler';
import { sides, type Side } from './physicalModel';

export interface ActorAsset {
  character: 'male' | 'female';
  bytes: Uint8Array;
}
const point = (bone: Bone) => position(bone.matrixWorld);
const turn = (bone: Bone) => orientation(bone.matrixWorld);
const orient = (bone: Bone, q: Quaternion) => {
  bone.quaternion.copy(orientation(bone.parent!.matrixWorld).invert().multiply(q));
  bone.updateMatrixWorld(true);
};

/** Measure the vertices used by the visible shoes. Ignore duplicates
 * from UV/normal splits so the mesh seam cannot bias the contact fit. */
export function bootSurface(mesh: SkinnedMesh, ankle: Bone, toe: Bone, side: Side) {
  // The shaft can be entirely driven by the shin and still touch
  // the opposite boot.
  const leg = new Set([ankle.parent!.name, ankle.name, toe.name]);
  const fill = skinPoints(mesh, (id) => skinWeightFor(mesh, id, (n) => leg.has(n)) > 0.5);
  const read = (out: Vector3[]) => {
    fill(out);
    const at = point(ankle);
    let low = Infinity;
    for (const a of out) {
      a.sub(at);
      low = Math.min(low, a.y);
    }
    return low;
  };
  const points: Vector3[] = [];
  read(points);
  const medial = Math.max(...points.map((q) => (side === 'l' ? -q.x : q.x)));
  if (!Number.isFinite(medial)) throw Error('No usable boot surface on ' + side);
  return { read, medial, vertices: points.length };
}

export async function actorBody(sampler: PoseSampler, asset: ActorAsset) {
  if (!['male', 'female'].includes(asset.character)) throw Error('Unknown example character.');
  const { scene, parser } = await parseBody(new Uint8Array(asset.bytes).buffer);
  const target = new RetargetRig(scene);
  try {
    return configureBody(sampler, asset.character, target, parser.associations);
  } catch (e) {
    target.dispose();
    throw e;
  }
}

function configureBody(
  sampler: PoseSampler,
  character: ActorAsset['character'],
  target: RetargetRig,
  associations: Awaited<ReturnType<typeof parseBody>>['parser']['associations'],
) {
  const mapping = autoMapBones([...target.bones.keys()]);
  // One example uses RigLToe11, the other uses RigLToes1.
  for (const s of sides) {
    const alias = 'Rig' + s.toUpperCase() + 'Toes1';
    if (!mapping['ball_' + s] && target.bones.has(alias)) mapping['ball_' + s] = alias;
  }
  const hiddenMeshes = defaultHiddenMeshes(
    target.meshes.map((m) => m.name),
    true,
  );
  const config = {
    name: character,
    id: character,
    asset: character,
    scale: 1,
    facing: 0,
    offsets: {},
    origin: 'skeleton' as const,
    mapping,
    hiddenMeshes,
    footIK: false,
    handIK: false,
  };
  target.configure(sampler.rig, config);
  if (!target.ready) throw Error('Incomplete character mapping.');
  // Store the anatomical neutral pose before returning to the physical
  // bind. The two outfits and Manny have different rest arm angles.
  target.apply(true);
  const calibration = new Map(
    Object.entries(mapping).map(([slot, name]) => {
      const bone = target.bones.get(name)!;
      const world = turn(bone);
      const basis = orientation(sampler.rig.rest.get(slot)!.world).invert().multiply(world);
      return [
        name,
        {
          slot,
          basis,
          inverse: basis.clone().invert(),
          localInverse: bone.quaternion.clone().normalize().invert(),
          worldInverse: world.clone().invert(),
          hinge: hinge(sampler.rig, slot),
        },
      ] as const;
    }),
  );
  target.resetToBind();
  const node = (bone: Bone | (typeof target.meshes)[number]) => {
    const index = associations.get(bone)?.nodes;
    if (index === undefined) throw Error('Unmapped character node ' + bone.name);
    return index;
  };
  const boneNodes = new Map([...target.bones].map(([k, b]) => [k, node(b)]));
  const hidden = target.meshes.filter((m) => !m.visible).map(node);
  const sole = target.meshes.find((m) => m.visible && m.name.startsWith('04_Feet_'));
  if (!(sole instanceof SkinnedMesh)) throw Error('Expected an articulated pair of boots.');
  const bone = (slot: string) => {
    const b = target.bones.get(mapping[slot]);
    if (!b) throw Error('Missing character bone ' + slot);
    return b;
  };
  const pelvis = bone('pelvis');
  // The short boot pivots under the instep. The wide boot has a long
  // lever in front of the ankle. These fits apply to the shipped
  // outfits only. The skeleton and the actual sole still set reach.
  const short = character === 'female';
  const fit = short
    ? { travel: 0.82, forward: 0.035, up: 0.77, down: 0.46, toe: 0.035, reserve: 0.705 }
    : { travel: 1.055, forward: 0, up: 0.665, down: 0.62, toe: 0.76, reserve: 0.76 };
  const limb = (side: Side) => {
    const [hip, knee, ankle, toe] = ['thigh', 'calf', 'foot', 'ball'].map((name) =>
      bone(name + '_' + side),
    );
    if (knee.parent !== hip || ankle.parent !== knee || toe.parent !== ankle)
      throw Error('Expected a connected leg on ' + side);
    const size = {
      thigh: point(hip).distanceTo(point(knee)),
      shank: point(knee).distanceTo(point(ankle)),
    };
    const surface = bootSurface(sole, ankle, toe, side);
    const rest = (stem: string) => position(sampler.rig.rest.get(stem + '_' + side)!.world);
    const length = rest('thigh').distanceTo(rest('calf')) + rest('calf').distanceTo(rest('foot'));
    const scale = (size.thigh + size.shank) / length;
    // Keep the horizontal direction of the upper and lower segments
    // from the source. Change swing, preserving the calibrated twist.
    const solve = (r: LegFrame, frame: number) => {
      const a = point(hip),
        b = point(knee),
        c = point(ankle);
      const dir = r.ankle.clone().sub(a),
        d = dir.length();
      const { thigh, shank } = size;
      if (d < Math.abs(thigh - shank) + 1e-6 || d >= thigh + shank)
        throw Error('Character leg beyond reach on ' + side + ' at frame ' + frame);
      dir.normalize();
      const bend = r.pole.clone().addScaledVector(dir, -r.pole.dot(dir));
      if (bend.lengthSq() < 1e-9)
        throw Error('Indeterminate knee plane on ' + side + ' at frame ' + frame);
      const along = (thigh * thigh - shank * shank + d * d) / (2 * d);
      const joint = a
        .clone()
        .addScaledVector(dir, along)
        .addScaledVector(bend.normalize(), Math.sqrt(Math.max(0, thigh * thigh - along * along)));
      const aim = (source: Vector3, goal: Vector3, bone: Bone) =>
        new Quaternion()
          .setFromUnitVectors(source.normalize(), goal.normalize())
          .multiply(turn(bone));
      const first = aim(b.clone().sub(a), joint.clone().sub(a), hip);
      const second = aim(c.clone().sub(b), r.ankle.clone().sub(joint), knee);
      const foot = turn(ankle);
      orient(hip, first);
      orient(knee, second);
      orient(ankle, foot);
    };
    const axis = rest('ball').sub(rest('foot')).setY(0).normalize();
    const inverse = orientation(sampler.rig.rest.get('foot_' + side)!.world).invert();
    function roll(sinceRelease: number) {
      const delta = orientation(sampler.rig.bones.get('foot_' + side)!.matrixWorld).multiply(
        inverse,
      );
      const rad = Math.asin(MathUtils.clamp(-axis.clone().applyQuaternion(delta).y, -1, 1));
      const pole = new Vector3(axis.z, 0, -axis.x)
        .applyQuaternion(delta)
        .applyQuaternion(orientation(ankle.parent!.matrixWorld).invert())
        .normalize();
      const goal = rad * (rad > 0 ? fit.up : fit.down);
      ankle.quaternion.premultiply(new Quaternion().setFromAxisAngle(pole, goal - rad));
      // The short toe hinge lies almost directly below the ankle.
      // Let it unfurl through the last part of stance, before the
      // pitch would drive the free ankle back down at release.
      const peel = short ? 0.74 * (1 - MathUtils.smoothstep(sinceRelease, -0.065, 0.022)) : 0;
      toe.quaternion.slerp(target.rest.get(toe.name)!.q, 1 - fit.toe - peel);
      ankle.updateMatrixWorld(true);
    }
    return { hip, knee, ankle, toe, size, surface, scale, solve, roll };
  };
  const legs = { l: limb('l'), r: limb('r') };
  const scale = (legs.l.scale + legs.r.scale) / 2;
  if (
    !Number.isFinite(scale) ||
    scale < 0.3 ||
    scale > 2 ||
    Math.abs(legs.l.scale - legs.r.scale) > 0.01
  )
    throw Error('Unexpected leg proportions.');
  // Cache local transforms after the editor's anatomical A/T-pose transfer.
  // Subsequent footwear passes never accumulate rotations across samples.
  const joints = [...target.bones.values()];
  function snapshot() {
    const snapshot = new Float64Array(7 * joints.length);
    joints.forEach((b, i) => {
      b.position.toArray(snapshot, i * 7);
      b.quaternion.toArray(snapshot, i * 7 + 3);
    });
    return snapshot;
  }
  function restore(values: Float64Array) {
    joints.forEach((b, i) => {
      b.position.fromArray(values, i * 7);
      b.quaternion.fromArray(values, i * 7 + 3);
    });
    target.root.updateMatrixWorld(true);
  }
  function place(center: Vector3) {
    pelvis.position.copy(pelvis.parent!.worldToLocal(center.clone()));
    pelvis.updateMatrixWorld(true);
  }
  return {
    target,
    legs,
    scale,
    pelvis,
    calibration,
    fit,
    place,
    snapshot,
    restore,
    mapping,
    hidden,
    boneNodes,
    boot: sole.name,
  };
}
export type ActorBody = Awaited<ReturnType<typeof actorBody>>;

/** Geometric knee angle and plane from the source segments in world space. */
export function bendAt(hip: Vector3, knee: Vector3, ankle: Vector3) {
  const a = knee.clone().sub(hip),
    b = ankle.clone().sub(knee);
  const flex = a.angleTo(b);
  const axis = ankle.clone().sub(hip).normalize();
  const pole = a.clone().addScaledVector(axis, -axis.dot(a));
  if (pole.lengthSq() < 1e-9) throw Error('Expected a walking knee with a bend direction.');
  return { flex: MathUtils.clamp(flex, 0, Math.PI), pole: pole.normalize() };
}

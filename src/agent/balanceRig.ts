import { Bone, Vector3 } from 'three';
import { rigLocal, type ControlId, type Pose } from '../core/model';
import { poseRig, type MannyRig } from '../scene/rig';
import { sides, type Settings } from './physicalModel';

// Between two pressure iterations only pelvic translation changes. The
// spine, head, arm and toe local matrices are invariant. Cache those
// matrices per sample and run the editor's actual two leg IK chains
// on a private, mesh-free skeleton. Keep the same order of matrix
// products as MannyRig.apply, including the final root transform.
export function balanceRig(source: MannyRig, cfg: Settings) {
  if (
    source.motionRig ||
    source.floating ||
    cfg.loads.some((l) => !/^index_03_[lr]$/.test(l.body)) ||
    cfg.payloads.some((load) => !/^hand_[lr]$/.test(load.body)) ||
    cfg.contacts?.some((c) =>
      c.effector.startsWith('foot_')
        ? !!c.relativeTo
        : (!c.marker && !c.offset) || (!!c.relativeTo && !c.relativeTo.startsWith('prop:')),
    )
  )
    return;
  const root = source.bones.get('root')!,
    pelvis = source.bones.get('pelvis')!;
  if (pelvis.parent !== root) return;
  const leg = (name: string) => /^(thigh|calf|foot)_[lr]$/.test(name);
  const keep = new Set<string>();
  // Kinetic segments use the first middle knuckle as the distal hand
  // landmark. Contact geometry uses the ankle and toe joint.
  const materialPoints = [
    ...(cfg.contacts ?? []).flatMap((c) => (c.marker ? [c.marker] : [])),
    ...cfg.loads.map((l) => l.body),
  ];
  for (const name of [
    'head',
    'middle_01_l',
    'middle_01_r',
    'ball_l',
    'ball_r',
    ...materialPoints,
  ]) {
    let b = source.bones.get(name);
    while (b && b !== root) {
      keep.add(b.name);
      b = source.bones.get(b.parent!.name);
    }
    if (!b) return;
  }
  const rig = poseRig(source);
  rig.root.matrixAutoUpdate = false;
  rig.root.matrix.copy(root.parent!.matrixWorld);
  // Restore the original local bind TRS exactly, avoiding a second
  // decompose of the bind matrices. The rest map is read-only here.
  rig.rest = source.rest;
  const bone = (name: string) => rig.bones.get(name)!;
  const mount = bone('root'),
    hip = bone('pelvis');
  const active: Bone[] = [];
  for (const b of rig.bones.values()) {
    if (leg(b.name)) active.push(b);
    else if (b !== mount && b !== hip) b.removeFromParent();
  }
  if (active.length !== 6) return;
  const reset = (b: Bone) => {
    const rest = source.rest.get(b.name)!;
    b.position.copy(rest.p);
    b.quaternion.copy(rest.q);
    b.scale.copy(rest.s);
  };
  reset(mount);
  const chain = Array.from(source.bones.values())
    .filter((b) => keep.has(b.name) && b !== pelvis)
    .map((b) => ({
      local: b.matrix,
      world: bone(b.name).matrixWorld,
      parent: bone(b.parent!.name).matrixWorld,
      solved: leg(b.name) ? bone(b.name).matrix : undefined,
    }));
  // Call immediately after a full solve of this sample and refresh when
  // a balance pass changes the counter-turn of the trunk and neck.
  function capture(input: Record<ControlId, Pose>) {
    const local = rigLocal(input);
    const targets = sides.map((side) => ({
      side,
      goal: source.footTarget(side, local),
      pole: new Vector3(...local[`knee_${side}`].p),
    }));
    const world = root.matrixWorld.clone(),
      q = pelvis.quaternion.clone(),
      s = pelvis.scale.clone();
    const links = chain.map((b) => ({
      matrix: b.solved ?? b.local.clone(),
      world: b.world,
      parent: b.parent,
    }));
    return (hips: Pose) => {
      rig.constraints = source.constraints;
      hip.position.copy(source.rest.get('pelvis')!.p).add(new Vector3(...hips.p));
      hip.quaternion.copy(q);
      hip.scale.copy(s);
      for (const b of active) reset(b);
      rig.root.updateMatrixWorld(true);
      for (const { side, goal, pole } of targets) rig.solve(side, 'leg', goal, pole);
      // No scene traversal from this point. The observer reads just
      // these world matrices, immediately and in the same call.
      mount.matrixWorld.copy(world);
      hip.matrixWorld.multiplyMatrices(world, hip.matrix);
      for (const b of links) b.world.multiplyMatrices(b.parent, b.matrix);
      return rig;
    };
  }
  return { capture };
}

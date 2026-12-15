import { Vector3, type Object3D } from 'three';
import type { Applied, BodyState } from './centroidal';
import type { distribute } from './contactForces';
import { round, xyz } from './contactGeometry';
import { effortBones } from './physicalModel';
import type { PoseSampler } from './poseSampler';

/** Net force and moment the parent must apply at each proximal limb joint
 * and at the two supported regional spine boundaries.
 * Sum the inertial wrenches of the distal subtree, subtract applied forces
 * (including the candidate ground reaction), and take moments at that joint.
 * Positions, loads and torques all use the same inertial, Y-up coordinates. */
export function limbLoads(sampler: PoseSampler) {
  const ancestors = new Map<string, string[]>();
  for (const [id, bone] of sampler.rig.bones) {
    const chain: string[] = [];
    for (let b: Object3D | null = bone; b; b = b.parent)
      if (effortBones.includes(b.name)) chain.push(b.name);
    ancestors.set(id, chain);
  }
  return (
    state: BodyState,
    inertial: Applied[],
    distribution: ReturnType<typeof distribute> | null,
  ) => {
    if (distribution && distribution.status !== 'solved') return null;
    // A prop body's attachment does not specify which hand carries its load.
    // Do not invent a load split for multi-hand interactions.
    if ([...inertial, ...state.loads].some((l) => l.body?.startsWith('prop:'))) return null;
    const totals = new Map<string, { point: Vector3; force: Vector3; torque: Vector3 }>();
    for (const part of state.segments)
      if (part.origin)
        totals.set(part.body ?? part.id, {
          point: part.origin,
          force: new Vector3(),
          torque: new Vector3(),
        });
    const accumulate = (load: Applied, sign: number) => {
      for (const id of ancestors.get(load.body ?? '') ?? []) {
        const joint = totals.get(id);
        if (!joint) continue;
        joint.force.addScaledVector(load.force, sign);
        joint.torque
          .addScaledVector(load.point.clone().sub(joint.point).cross(load.force), sign)
          .addScaledVector(load.torque, sign);
      }
    };
    for (const p of inertial) accumulate(p, 1);
    for (const l of state.loads) accumulate(l, -1);
    for (const foot of distribution?.feet ?? [])
      accumulate(
        {
          body: 'foot_' + foot.side,
          point: new Vector3(...foot.cop),
          force: new Vector3(...foot.forceN),
          torque: new Vector3(0, foot.freeMomentNm, 0),
        },
        -1,
      );
    return Object.fromEntries(
      Array.from(totals, ([id, w]) => [
        id,
        {
          forceN: xyz(w.force),
          momentNm: xyz(w.torque),
          magnitudeNm: round(w.torque.length()),
        },
      ]),
    );
  };
}

import { Quaternion, Vector3 } from 'three';
import { AttachmentSolver } from '../scene/attachments';
import { boneFollowing } from '../core/boneFollowing';
import { controllerConstraints } from '../core/controllerConstraints';
import { evaluate, sample, type Pose } from '../core/model';
import { keySamples } from './angularBalance';
import { orientation } from './contactGeometry';
import { Observer, type Observation } from './motionObservations';
import type { Settings, Side } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { vec } from './worldTracks';
import { balanceRig } from './balanceRig';

/** Cache the unedited FK and IK tracks while the controller refits the
 * pelvis under a moving upper body. Use solved link masses on every pass. */
export function massTargets(sampler: PoseSampler, clip: Clip, cfg: Settings, s: number) {
  const p = clip.project;
  const observer = new Observer(sampler, clip, cfg);
  const origin = observer.read(0, false).com.clone();
  const inverse = orientation(sampler.rig.rest.get('root')!.world).invert();
  const constraints = controllerConstraints(p);
  const samples = Array.from({ length: s * p.end + 1 }, (_, i) => {
    const f = i / s;
    const following = boneFollowing(p, f);
    const bindings = Object.entries(following);
    const fixed = bindings.every(([id, key]) => id.startsWith('prop:') && key?.target === 'world');
    // A world-relative prop has no dependence on a candidate hip
    // translation. Resolve it once on the full rig, then reuse its
    // world matrix in each trial at this time.
    const values =
      fixed && bindings.length && (cfg.loads.length || cfg.door)
        ? sampler.solve(clip, f)
        : evaluate(p, f);
    return {
      f,
      base: sample(p.tracks.hips, f),
      values,
      basis: inverse.clone().multiply(new Quaternion(...values.root.q).invert()),
      following,
      fixed,
      offset: new Vector3(),
    };
  });
  const compact = samples.every((q) => q.fixed) ? balanceRig(sampler.rig, cfg) : undefined;
  // evaluate() still expresses world-following props in root space.
  // Resolve the bindings before measuring a spring or prop load in
  // each trial, just as PoseSampler does for the final audit.
  const attachments =
    (cfg.loads.length || cfg.door) && samples.some((q) => !q.fixed)
      ? new AttachmentSolver()
      : undefined;
  const prepared = new Map<
    number,
    ReturnType<NonNullable<ReturnType<typeof balanceRig>>['capture']>
  >();
  const rows = new Array<Observation>(samples.length),
    hips = new Array<Pose>(samples.length);
  function solve(i: number, target: Vector3, precision = 1e-9) {
    const { f, base, values, following, offset, basis } = samples[i];
    for (let iter = 0; iter < 32; iter++) {
      hips[i] = { ...base, p: offset.clone().applyQuaternion(basis).add(vec(base.p)).toArray() };
      const input = { ...values, hips: hips[i] };
      const cached = prepared.get(i);
      if (cached) rows[i] = observer.capture(f, input, false, cached(hips[i]));
      else {
        sampler.rig.apply(
          input,
          { leg_l: 'ik', leg_r: 'ik', arm_l: 'fk', arm_r: 'fk' },
          following,
          false,
          constraints,
        );
        if (!samples[i].fixed) attachments?.apply(sampler.rig, input, p, f);
        rows[i] = observer.capture(f, input, false);
        if (compact) prepared.set(i, compact.capture(input));
      }
      const error = target.clone().sub(rows[i].com);
      if (error.length() < precision) return;
      // As a knee approaches full extension the moment arm changes
      // quickly. A damped residual avoids crossing the IK boundary
      // repeatedly, while well-conditioned samples stay on the fast path.
      offset.addScaledVector(error, iter < 9 ? 1.11 : 0.51);
    }
    if (target.distanceTo(rows[i].com) > 0.00002)
      throw Error(
        'Unreachable mass centre at frame ' + f + '. Reduce the displacement or adjust the stance.',
      );
  }
  // Spatial controls in evaluate() are world-space. A changed target
  // must rebuild that sample's cached IK before balancing it again.
  function moveFoot(i: number, side: Side, ankle: Vector3, rotation: Quaternion) {
    const id = side === 'l' ? 'foot_l' : 'foot_r';
    const { values } = samples[i];
    values[id] = { ...values[id], p: ankle.toArray(), q: rotation.toArray() };
    prepared.delete(i);
  }
  const twistChain = [
    ['spine_02', 'spine_02', 0.27],
    ['chest', 'spine_03', 0.39],
    ['spine_04', 'spine_04', 0.34],
    ['neck_01', 'neck_01', -0.47],
    ['neck_02', 'neck_02', -0.53],
  ] as const;
  let twisted = false;
  function turn(angles: Float64Array) {
    twisted = true;
    for (const [i, { values, following }] of samples.entries()) {
      if (!angles[i]) continue;
      prepared.delete(i);
      sampler.rig.apply(
        { ...values, hips: hips[i] },
        { leg_l: 'ik', leg_r: 'ik', arm_l: 'fk', arm_r: 'fk' },
        following,
        false,
        constraints,
      );
      // All axes use the original prefixes. The inverse neck contribution
      // protects the authored world head direction during counterrotation.
      for (const [id, bone, weight] of twistChain) {
        const basis = orientation(sampler.rig.bones.get(bone)!.matrixWorld).invert();
        const axis = new Vector3(0, 1, 0).applyQuaternion(basis);
        const q = new Quaternion(...values[id].q)
          .multiply(new Quaternion().setFromAxisAngle(axis, weight * angles[i]))
          .normalize();
        values[id] = { ...values[id], q: q.toArray() };
      }
    }
  }
  function commit(translationOnly = false) {
    if (twisted)
      keySamples(
        clip,
        samples.flatMap(({ values, f }) => twistChain.map(([id]) => ({ id, f, pose: values[id] }))),
        s,
        'rotation',
      );
    keySamples(
      clip,
      hips.map((pose, i) => ({ id: 'hips', f: i / s, pose })),
      s,
      translationOnly ? 'position' : 'both',
    );
  }
  return {
    rows,
    origin,
    solve,
    commit,
    turn,
    moveFoot,
    turnControls: twistChain.map(([id]) => id),
  };
}

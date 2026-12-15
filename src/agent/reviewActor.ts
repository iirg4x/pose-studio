import * as T from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { bootSurface } from './actorBody';
import { sides } from './physicalModel';

export interface FittedReview {
  id: 'male' | 'female';
  mapping: Record<string, string>;
  bones: number;
  rootTravelM: [number, number, number];
  rateHz: number;
  samples: number;
}

/** Use the same bytes that passed the playback audit. Loading the original
 * costume and solving a second IK approximation here would hide bad keys. */
export function reviewActor(
  { scene, animations }: Pick<GLTF, 'scene' | 'animations'>,
  info: FittedReview,
  end: number,
  fps: number,
) {
  const all = new Map<string, T.Bone>(),
    meshes: T.SkinnedMesh[] = [];
  const travel = scene.getObjectByName('PoseRoot');
  scene.traverse((o) => {
    if (o instanceof T.Bone) all.set(o.name, o);
    if (o instanceof T.SkinnedMesh) meshes.push(o);
  });
  if (
    !travel ||
    all.size !== info.bones ||
    meshes.length !== 6 ||
    animations.length !== 1 ||
    animations[0].tracks.length !== 3 * (all.size + 1) ||
    Math.abs(animations[0].duration - end / fps) > 1e-4 ||
    Math.abs((info.samples - 1) / info.rateHz - end / fps) > 1e-6
  )
    throw Error('The character preview does not match the audited GLB.');
  for (const o of meshes) {
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!(m instanceof T.MeshStandardMaterial && m.map?.image))
        throw Error('Missing character colour map.');
    }
  }
  const bones = new Map<string, T.Bone>();
  for (const [slot, name] of Object.entries(info.mapping)) {
    const b = all.get(name);
    if (!b) throw Error('Missing character landmark ' + slot);
    bones.set(slot, b);
  }
  const head = meshes.find((o) => o.name.startsWith('01_Head_'));
  const boots = meshes.find((o) => o.name.startsWith('04_Feet_'));
  if (!head || !boots) throw Error('Missing character head or boots.');
  const mixer = new T.AnimationMixer(scene);
  const action = mixer.clipAction(animations[0]).setLoop(T.LoopOnce, 1);
  action.clampWhenFinished = true;
  const seek = (frame: number) => {
    // The framing pass, arbitrary inspection order and repeated laps can
    // seek backwards past the end of a clamped action.
    action.reset().play();
    mixer.setTime(frame / fps);
    scene.updateMatrixWorld(true);
  };
  const position = (slot: 'root' | 'pelvis') =>
    (slot === 'root' ? travel : bones.get(slot)!).getWorldPosition(new T.Vector3());
  seek(0);
  const origin = position('root');
  const feet = sides.map((side) => {
    const ankle = bones.get('foot_' + side)!;
    const surface = bootSurface(boots, ankle, bones.get('ball_' + side)!, side);
    return { side, ankle, surface, points: [] as T.Vector3[] };
  });
  seek(end);
  const actual = position('root').sub(origin);
  if (actual.distanceTo(new T.Vector3(...info.rootTravelM)) > 0.0001)
    throw Error('Character travel differs from the verified clip.');
  seek(0);
  if (position('root').distanceTo(origin) > 0.0001)
    throw Error('Could not rewind the fitted character.');
  function bounds(focus: string, include: (v: T.Vector3) => void) {
    // Head pivot and shoe levers differ from the authoring body. Include
    // the actual extremities when choosing both wide and detail cameras.
    for (const mesh of [head!, boots!]) {
      if ((mesh === head && focus === 'feet') || (mesh === boots && focus === 'upper')) continue;
      mesh.computeBoundingBox();
      const { min, max } = mesh.boundingBox!;
      for (let i = 0; i < 8; i++)
        include(
          new T.Vector3(
            i & 1 ? max.x : min.x,
            i & 2 ? max.y : min.y,
            i & 4 ? max.z : min.z,
          ).applyMatrix4(mesh.matrixWorld),
        );
    }
  }
  // For private inspection, show only visible near-floor material points.
  // Source centres of pressure have no direct counterpart on another rig.
  function contactMarks(floor: number) {
    return feet.flatMap(({ side, ankle, surface, points }) => {
      const at = ankle.getWorldPosition(new T.Vector3());
      surface.read(points);
      return points
        .filter((p) => p.y + at.y <= floor + 0.002)
        .map((p) => ({ point: p.clone().add(at), side }));
    });
  }
  return { scene, seek, position, bones, bounds, contactMarks };
}

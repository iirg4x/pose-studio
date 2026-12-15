import { Matrix4, Vector3 } from 'three';
import { orientation, position } from './contactGeometry';
import { clipExportFiles, type ClipBake } from '../core/fbx/clip';
import { readFbxScene, sampleRig } from '../core/fbx/scene';
import skeleton from '../unreal/manny-skeleton.json';
import type { Clip, PoseSampler } from './poseSampler';
import type { Compare } from './exportMotion';

/** Use exactly the stock single-clip FBX writer and stock rest axes. */
export async function bakeFbx(
  sampler: PoseSampler,
  clip: Clip,
  substeps: number,
  compare: Compare,
) {
  const { fps, end, name } = clip.project,
    rate = fps * substeps,
    last = end * substeps;
  const identity = new Matrix4().toArray();
  const down = new Matrix4().makeRotationX(-Math.PI / 2);
  const rest = skeleton.bones.map((b) => {
    const matrix = new Matrix4().set(...(b.matrix.flat() as Parameters<Matrix4['set']>));
    const world = down.clone().multiply(matrix);
    return { name: b.name, world, inverse: world.clone().invert() };
  });
  const unit = new Vector3(1, 1, 1);
  const frames = Array.from({ length: last + 1 }, (_, frame) => {
    sampler.solve(clip, frame / substeps);
    const bodyBones = sampler.rig.deformation();
    // The original bind values contain a few parts per million of shear.
    // Remove that noise before the stock FBX writer takes Euler angles near
    // a vertical helper axis. Preserve the world position and the reference axes.
    for (const b of rest) {
      const world = new Matrix4().fromArray(bodyBones[b.name]).multiply(b.world);
      bodyBones[b.name] = new Matrix4()
        .compose(position(world), orientation(world), unit)
        .multiply(b.inverse)
        .toArray();
    }
    return {
      frame,
      bodyBones,
      bones: {},
      props: {},
      bodyProps: {},
      camera: { matrix: identity, fov: 60 },
    };
  });
  const data: ClipBake = {
    name,
    fps: rate,
    end: last,
    cameraReference: identity,
    frames,
    geometry: {},
    project: { editing: 'body', fps: rate, end: last, tracks: {}, otherTracks: {} },
  };
  const unused = async () => {
    throw Error('Unexpected mesh in an animation-only export.');
  };
  const files = await clipExportFiles(data, {
    skeleton,
    includeMesh: false,
    manny: unused,
    asset: unused,
  });
  const binary = files.find((f) => f.path === 'Manny_Body.fbx')!.data;
  const scene = readFbxScene(binary),
    rig = scene.rigs[0],
    action = rig?.actions[0];
  if (
    !action ||
    Math.abs(action.end - action.start - end / fps) > 1e-5 ||
    rig.bones.length !== sampler.rig.bones.size
  )
    throw Error('Incorrect duration or missing bones after FBX import.');
  // The FBX reader returns Y-up world transforms. Remove the Unreal rest axes
  // and restore the bind transforms of the authoring bones before comparing.
  const transforms = new Map(
    rest.map((b) => {
      const idx = rig.bones.findIndex((imported) => imported.name === b.name);
      const offset = b.inverse.clone().multiply(sampler.rig.rest.get(b.name)!.world);
      return [b.name, { idx, offset }];
    }),
  );
  for (let i = 0; i <= last; i++) {
    const sample = sampleRig(scene, rig, action, action.start + i / rate);
    compare(i, (id) => {
      const t = transforms.get(id);
      return t && sample[t.idx]?.clone().multiply(t.offset);
    });
  }
  return binary;
}

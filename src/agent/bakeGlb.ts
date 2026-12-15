import { AnimationMixer, Bone, LoopOnce, Object3D, Quaternion } from 'three';
import { matrix } from '../core/model';
import { sceneProps } from './sceneProps';
import { propPlacement } from './payloadBox';
import { glbBytes } from './glbBytes';
import { readGlb } from '../core/fbx/gltf';
import { parseBody } from './headless';
import type { Clip, PoseSampler } from './poseSampler';
import type { Compare } from './exportMotion';

/** Append new motion to a private copy of the original GLB. Preserve all skin
 * influences, primitives, embedded textures and inverse bind matrices verbatim. */
export async function bakeGlb(
  sampler: PoseSampler,
  clip: Clip,
  model: Uint8Array,
  substeps: number,
  compare: Compare,
) {
  const { json, buffers } = readGlb(model);
  const { fps, end, name } = clip.project,
    rate = fps * substeps,
    count = end * substeps + 1;
  const nodes = json.nodes!,
    accessors = json.accessors!,
    views = json.bufferViews!;
  if (buffers.length !== 1 || json.buffers?.length !== 1 || json.buffers[0].uri)
    throw Error('Expected a self-contained Manny GLB.');
  const chunks = [buffers[0]];
  let length = chunks[0].byteLength;
  const add = (values: Float32Array, size: 1 | 3 | 4) => {
    if (!values.every(Number.isFinite) || values.length !== count * size)
      throw Error('Invalid transform samples.');
    const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
    const view = views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length }) - 1;
    chunks.push(bytes);
    length += bytes.length;
    return (
      accessors.push({
        bufferView: view,
        componentType: 5126,
        count,
        type: size === 1 ? 'SCALAR' : 'VEC' + size,
        ...(size === 1 ? { min: [values[0]], max: [values[count - 1]] } : {}),
      }) - 1
    );
  };
  const time = add(
    Float32Array.from({ length: count }, (_, i) => i / rate),
    1,
  );
  const anim: NonNullable<typeof json.animations>[number] = { name, channels: [], samplers: [] };
  const tracks = Array.from(sampler.rig.bones, ([id, bone]) => {
    const node = nodes.findIndex((n) => n.name === id);
    if (node < 0 || nodes[node].matrix) throw Error('Missing TRS bone in the authoring GLB: ' + id);
    return {
      node,
      bone: bone as Object3D,
      p: new Float32Array(count * 3),
      q: new Float32Array(count * 4),
      s: new Float32Array(count * 3),
    };
  });
  const props = sceneProps(clip.project).map(({ id, name, asset, append }) => {
    const { node, length: next } = append(json, chunks, length, name);
    length = next;
    const object = new Object3D();
    tracks.push({
      node,
      bone: object,
      p: new Float32Array(count * 3),
      q: new Float32Array(count * 4),
      s: new Float32Array(count * 3),
    });
    return { id, name, object, placement: propPlacement(asset) };
  });
  const q = new Quaternion();
  for (let i = 0; i < count; i++) {
    const values = sampler.solve(clip, i / substeps);
    for (const { object, id, placement } of props)
      matrix(values[id])
        .multiply(placement)
        .decompose(object.position, object.quaternion, object.scale);
    for (const track of tracks) {
      const bone = track.bone;
      bone.position.toArray(track.p, 3 * i);
      bone.scale.toArray(track.s, 3 * i);
      q.copy(bone.quaternion).normalize();
      if (i && q.dot(new Quaternion().fromArray(track.q, 4 * i - 4)) < 0)
        q.set(-q.x, -q.y, -q.z, -q.w);
      q.toArray(track.q, 4 * i);
    }
  }
  for (const { node, p, q, s } of tracks) {
    for (const [path, values, size] of [
      ['translation', p, 3],
      ['rotation', q, 4],
      ['scale', s, 3],
    ] as const) {
      const output = add(values, size);
      const idx = anim.samplers.push({ input: time, output, interpolation: 'LINEAR' }) - 1;
      anim.channels.push({ sampler: idx, target: { node, path } });
    }
  }
  json.buffers[0].byteLength = length;
  json.animations = [anim];
  const encoded = glbBytes(json, chunks);

  // Exercise the playback loader, including the final clamped sample.
  const { scene, animations } = await parseBody(encoded.buffer);
  const action = animations[0];
  if (
    animations.length !== 1 ||
    action.tracks.length !== 3 * tracks.length ||
    Math.abs(action.duration - end / fps) > 1e-4
  )
    throw Error('Incorrect duration or missing channels after GLB import.');
  const targets = new Map<string, Object3D>();
  scene.traverse((o) => {
    if (o instanceof Bone) targets.set(o.name, o);
    for (const { id, name } of props) if (o.name === name) targets.set(id, o);
  });
  const mixer = new AnimationMixer(scene);
  const playing = mixer.clipAction(action).setLoop(LoopOnce, 1);
  playing.clampWhenFinished = true;
  playing.play();
  try {
    for (let i = 0; i < count; i++) {
      mixer.setTime(i / rate);
      scene.updateMatrixWorld(true);
      compare(i, (id) => targets.get(id)?.matrixWorld);
    }
  } finally {
    mixer.stopAllAction();
    mixer.uncacheRoot(scene);
  }
  return encoded;
}

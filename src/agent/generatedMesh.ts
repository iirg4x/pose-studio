import { Color, Vector3 } from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { Gltf } from '../core/fbx/gltf';
import { pose, type Track, type V3 } from '../core/model';
import { glbBytes } from './glbBytes';

type Finishes = readonly (readonly [string, number, number, number])[];
export function boxes(materials: Finishes) {
  const parts = materials.map(() => ({
    p: [] as number[],
    n: [] as number[],
    ix: [] as number[],
    ids: new Map<string, number>(),
  }));
  function box(mat: number, at: V3, size: V3, radius: number, segments = 1) {
    const g = new RoundedBoxGeometry(...size, segments, radius);
    const pos = g.getAttribute('position'),
      nor = g.getAttribute('normal'),
      dst = parts[mat];
    for (let i = 0; i < pos.count; i++) {
      const p = new Vector3().fromBufferAttribute(pos, i).add(new Vector3(...at));
      const v = new Vector3().fromBufferAttribute(nor, i);
      const key = [...p.toArray(), ...v.toArray()].map((x) => Math.round(x * 1e6)).join(',');
      let id = dst.ids.get(key);
      if (id === undefined) {
        id = dst.ids.size;
        dst.ids.set(key, id);
        dst.p.push(...p.toArray());
        dst.n.push(...v.toArray());
      }
      dst.ix.push(id);
    }
    g.dispose();
  }
  return { parts, box };
}
export function appendParts(
  json: Gltf['json'],
  chunks: Uint8Array[],
  start: number,
  name: string,
  materials: Finishes,
  parts: ReturnType<typeof boxes>['parts'],
) {
  const materialsOut = (json.materials ??= []),
    meshes = (json.meshes ??= []),
    views = (json.bufferViews ??= []),
    accessors = (json.accessors ??= []),
    nodes = (json.nodes ??= []);
  let offset = start;
  function data(values: Float32Array | Uint32Array, size: 1 | 3, position = false) {
    const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
    const id = views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength }) - 1;
    offset += bytes.byteLength;
    chunks.push(bytes);
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity];
    if (position)
      values.forEach((x, i) => {
        min[i % 3] = Math.min(x, min[i % 3]);
        max[i % 3] = Math.max(x, max[i % 3]);
      });
    return (
      accessors.push({
        bufferView: id,
        componentType: size === 3 ? 5126 : 5125,
        count: values.length / size,
        type: size === 3 ? 'VEC3' : 'SCALAR',
        ...(position ? { min, max } : {}),
      }) - 1
    );
  }
  const primitives = parts.map(({ p, n, ix }, i) => {
    const [label, hex, metallicFactor, roughnessFactor] = materials[i];
    // Pow in an sRGB conversion can differ by one ULP across JS engines.
    // Encode float32 colour factors so browser and Node asset hashes agree.
    const rgb = new Color(hex).toArray().map(Math.fround);
    const material =
      materialsOut.push({
        name: label,
        pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor, roughnessFactor },
      }) - 1;
    const attributes = {
      POSITION: data(new Float32Array(p), 3, true),
      NORMAL: data(new Float32Array(n), 3),
    };
    return { attributes, material, indices: data(new Uint32Array(ix), 1) };
  });
  const mesh = meshes.push({ name, primitives }) - 1;
  const node = nodes.push({ name, mesh }) - 1;
  const scene = json.scenes![json.scene ?? 0];
  (scene.nodes ??= []).push(node);
  return { node, length: offset };
}

export type AppendMesh = (
  json: Gltf['json'],
  chunks: Uint8Array[],
  start: number,
  name: string,
) => { node: number; length: number };
export function portableProp(name: string, append: AppendMesh) {
  const json = {
    asset: { version: '2.0', generator: 'Pose Studio' },
    scene: 0,
    scenes: [{ nodes: [] as number[] }],
    buffers: [{ byteLength: 0 }],
  };
  const chunks: Uint8Array[] = [];
  const { length } = append(json, chunks, 0, name);
  json.buffers[0].byteLength = length;
  const bytes = glbBytes(json, chunks);
  const hash = Array.from(sha256(bytes), (n) => n.toString(16).padStart(2, '0')).join('');
  return { bytes, hash };
}

// A project can have an unused prop track after undo. Reuse only a
// default identity, preserving authored curves even after unbinding.
export function vacant(track: Track | undefined) {
  if (!track) return true;
  const key = track.keys[0];
  if (
    track.keys.length !== 1 ||
    key.frame !== 0 ||
    track.spaces.length ||
    track.interpolation !== 'smooth' ||
    Object.keys(track).some((k) => !['keys', 'spaces', 'interpolation'].includes(k)) ||
    Object.keys(key).some((k) => !['frame', 'p', 'q', 'grip', 'fov'].includes(k))
  )
    return false;
  return [pose(), pose([0, 1, 0], [0, 0, 0, 1], [0, 0, 0, 0, 0])].some(
    (v) =>
      key.fov === v.fov &&
      (['p', 'q', 'grip'] as const).every(
        (c) => v[c].length === key[c].length && v[c].every((n, i) => n === key[c][i]),
      ),
  );
}

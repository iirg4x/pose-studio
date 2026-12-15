import { Matrix4, Vector3 } from 'three';
import type { Gltf } from '../core/fbx/gltf';
import { hydratePropTracks, projectProps } from '../core/assets';
import { pose, type Project } from '../core/model';
import { appendParts, boxes, portableProp, vacant } from './generatedMesh';
import { caseSize, gripFrame, handleHeight, type Carry } from './carry';

const materials = [
  ['Saffron shell', 0xe47833, 0.19, 0.37],
  ['Graphite rubber', 0x212831, 0.03, 0.55],
  ['Brushed steel', 0x9ca7b0, 0.75, 0.28],
  ['Recess', 0xa03c18, 0.18, 0.46],
  ['Ivory enamel', 0xf5dbc0, 0.1, 0.43],
] as const;

// A single small original case with a solid handle. The same GLB geometry
// is embedded in the editable library and the baked motion. Its local
// origin is the centre of the uniform-box inertia approximation.
function components() {
  const { box, parts } = boxes(materials);
  const [w, h, d] = caseSize;
  box(1, [0, 0, 0], [0.024, h - 0.003, d - 0.005], 0.009, 2);
  for (const s of [-1, 1]) {
    box(0, [s * 0.034, 0, 0], [0.054, h - 0.006, d - 0.006], 0.022, 3);
    box(1, [s * 0.007, 0, 0], [0.006, h, d], 0.002);
    for (const z of [-0.144, -0.096, -0.048, 0, 0.048, 0.096, 0.144]) {
      box(0, [s * (w / 2 - 0.006), -0.009, z], [0.012, 0.194, 0.023], 0.0055, 2);
    }
    box(1, [s * 0.061, 0.106, -0.107], [0.005, 0.023, 0.094], 0.0023);
    box(2, [s * 0.064, 0.106, -0.11], [0.002, 0.007, 0.054], 0.001);
    box(4, [s * 0.064, 0.106, -0.074], [0.002, 0.007, 0.009], 0.001);
    for (const z of [-0.156, 0.156]) {
      box(1, [s * 0.036, -0.14, z], [0.042, 0.016, 0.052], 0.007);
      box(3, [s * 0.055, 0.002, z + Math.sign(z) * 0.043], [0.008, 0.204, 0.009], 0.004);
    }
    box(1, [0, 0.147, s * 0.068], [0.058, 0.019, 0.044], 0.008);
    box(2, [0, 0.18, s * 0.068], [0.016, 0.067, 0.018], 0.007);
    box(1, [0, 0.211, s * 0.066], [0.024, 0.037, 0.024], 0.011, 2);
    box(2, [0, 0.143, s * 0.149], [0.04, 0.017, 0.052], 0.005);
    box(1, [0, 0.151, s * 0.149], [0.025, 0.009, 0.033], 0.003);
  }
  box(1, [0, handleHeight, 0], [0.025, 0.025, 0.147], 0.012, 3);
  return parts;
}
let parts: ReturnType<typeof components> | undefined;
export function appendCase(json: Gltf['json'], chunks: Uint8Array[], start: number, name: string) {
  return appendParts(json, chunks, start, name, materials, (parts ??= components()));
}
function portableCase() {
  return portableProp('CarryCase', appendCase);
}
let asset: ReturnType<typeof portableCase> | undefined;
export const caseAsset = () => (asset ??= portableCase());
export const caseId = (side: Carry['side']) => `prop:case_${side}` as const;
export function caseProps(p: Project) {
  return (['l', 'r'] as const).flatMap((side) => {
    const id = caseId(side);
    const a = p.props?.[id];
    if (!a?.visible || a.asset !== caseAsset().hash) return [];
    return [{ id, name: 'CarryCase_' + side, asset: a }];
  });
}
export function attachCase(p: Project, c: Carry) {
  const { side } = c,
    id = caseId(side);
  if (p.props?.[id] || !vacant(p.tracks[id]))
    throw Error('The case slot is already in use. Preserve that prop on its original take.');
  const { center, q } = gripFrame(side);
  p.props = {
    ...projectProps(p),
    [id]: {
      name: 'Travel case',
      asset: caseAsset().hash,
      scale: 1,
      rotation: [0, 0, 0],
      offset: [0, 0, 0],
      visible: true,
    },
  };
  hydratePropTracks(p);
  const identity = new Matrix4().identity().toArray();
  const local = new Matrix4().compose(center, q, new Vector3(1, 1, 1)).toArray();
  p.tracks[id] = {
    keys: [{ frame: 0, ...pose() }],
    spaces: [],
    interpolation: 'smooth',
    following: [
      {
        frame: 0,
        target: side === 'l' ? 'wrist_l' : 'wrist_r',
        position: true,
        rotation: true,
        world: local,
        local: identity,
        parent: identity.slice(),
      },
    ],
  };
  return id;
}

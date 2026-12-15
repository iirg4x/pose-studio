import { Matrix4, Quaternion, Vector3 } from 'three';
import { hydratePropTracks, projectProps } from '../core/assets';
import { matrix, pose, type Project, type V3 } from '../core/model';
import { appendParts, boxes, portableProp, vacant, type AppendMesh } from './generatedMesh';
import type { SpringPad } from './physicalModel';

// Local +Z runs into the panel. The plunger's origin is at the centre
// of its exposed face, so the mesh and the contact share a material point.
function build(name: string, height: number) {
  const materials =
    height > 0
      ? ([
          ['Brushed graphite', 0x495760, 0.48, 0.39],
          ['Soft black trim', 0x151d25, 0.12, 0.48],
          ['Silver surround', 0xaeb7ba, 0.55, 0.32],
          ['Indicator', 0x56dcc7, 0.08, 0.32],
        ] as const)
      : ([
          ['Vermilion cap', 0xf46334, 0.06, 0.35],
          ['Collar', 0xa2331e, 0.16, 0.41],
        ] as const);
  const { box, parts } = boxes(materials);
  if (height > 0) {
    box(1, [0, -height + 0.009, 0.105], [0.284, 0.018, 0.322], 0.007, 2);
    box(0, [0, -height + 0.021, 0.105], [0.278, 0.02, 0.316], 0.009, 2);
    box(1, [0, -height + 0.04, 0.096], [0.108, 0.031, 0.122], 0.012, 2);
    box(0, [0, -height / 2, 0.096], [0.077, height - 0.07, 0.082], 0.01, 2);
    box(1, [0, -height / 2, 0.055], [0.015, height - 0.115, 0.003], 0.001, 1);
    box(1, [0, -0.13, 0.096], [0.092, 0.037, 0.096], 0.009, 2);
    box(0, [0, 0.008, 0.098], [0.186, 0.251, 0.107], 0.019, 3);
    box(2, [0, 0.008, 0.051], [0.184, 0.248, 0.03], 0.013, 3);
    box(1, [0, 0.008, 0.042], [0.172, 0.235, 0.018], 0.008, 3);
    box(0, [0, 0, 0.039], [0.106, 0.106, 0.021], 0.01, 3);
    box(1, [0, 0, 0.036], [0.092, 0.092, 0.021], 0.009, 3);
    box(3, [0, 0.087, 0.033], [0.057, 0.006, 0.003], 0.0014, 2);
    for (const x of [-0.016, 0, 0.016]) box(0, [x, -0.08, 0.033], [0.009, 0.003, 0.003], 0.001, 1);
  } else {
    box(0, [0, 0, 0.019], [0.076, 0.076, 0.038], 0.009, 4);
    box(1, [0, 0, 0.037], [0.078, 0.078, 0.025], 0.01, 3);
  }
  const append: AppendMesh = (json, chunks, start, label) =>
    appendParts(json, chunks, start, label, materials, parts);
  return { name, append, model: portableProp(name, append) };
}
let recent:
  | { height: number; cap: ReturnType<typeof build>; post: ReturnType<typeof build> }
  | undefined;
function components(spring: SpringPad, floor: number) {
  const height = +(spring.origin[1] - floor).toFixed(8);
  if (!recent || recent.height !== height)
    recent = {
      height,
      cap: recent?.cap ?? build('PressCap', 0),
      post: build('PressPanel', height),
    };
  return [
    { id: spring.post, ...recent.post },
    { id: spring.cap, ...recent.cap },
  ];
}
export function mountPad(
  p: Project,
  spring: SpringPad,
  axis: Vector3,
  at: (f: number) => Vector3,
  from: number,
  to: number,
  grid: number,
) {
  const q = padOrientation(axis).toArray();
  const items = components(spring, p.physicalModel?.floorY ?? 0);
  for (const { id } of items)
    if (p.props?.[id] || !vacant(p.tracks[id]))
      throw Error(
        'The press panel slot is already in use. Keep the original props on their own take.',
      );
  const props = { ...projectProps(p) };
  for (const { id, model } of items) {
    props[id] = {
      name: id === spring.cap ? 'Button' : 'Panel',
      asset: model.hash,
      scale: 1,
      rotation: [0, 0, 0],
      offset: [0, 0, 0],
      visible: true,
    };
  }
  p.props = props;
  hydratePropTracks(p);
  const start = pose([...spring.origin], q);
  const binding = matrix(start).toArray();
  for (const { id } of items) {
    const keys = [{ frame: 0, ...start }];
    if (id === spring.cap)
      for (let i = from * grid; i <= to * grid; i++) {
        const frame = i / grid;
        keys.push({ frame, ...pose(at(frame).toArray() as V3, q) });
      }
    p.tracks[id] = {
      keys,
      spaces: [],
      interpolation: 'linear',
      following: [
        {
          frame: 0,
          target: 'world',
          position: true,
          rotation: true,
          world: binding,
          local: binding.slice(),
          parent: new Matrix4().toArray(),
        },
      ],
    };
  }
}
export function padOrientation(axis: Vector3) {
  return new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.atan2(axis.x, axis.z));
}
export function padProps(p: Project, spring: SpringPad, floor: number) {
  return components(spring, floor).map(({ id, ...piece }) => {
    const asset = p.props?.[id];
    if (!asset?.visible || asset.asset !== piece.model.hash)
      throw Error(
        'Restore the visible button and matching panel model before checking its spring.',
      );
    return { id, ...piece, asset, fixed: true };
  });
}

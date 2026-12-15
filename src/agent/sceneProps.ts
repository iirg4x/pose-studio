import { Matrix4, Vector3 } from 'three';
import { doorProps } from './doorAsset';
import { checkedFixture, stairAsset } from './actionProps';
import { padProps } from './pressPad';
import { hydratePropTracks, projectProps, type PropAsset } from '../core/assets';
import { pose, type Project, type ControlId, type V3 } from '../core/model';
import { appendParts, boxes, portableProp, vacant, type AppendMesh } from './generatedMesh';
import { caseProps, caseAsset, appendCase } from './caseAsset';
import type { LowBox } from './crossing';

const beamId = 'prop:step_beam';
const materials = [
  ['Tangerine foam', 0xe67935, 0.06, 0.47],
  ['Rubber base', 0x222f3b, 0.08, 0.6],
  ['Woven band', 0xffe0b1, 0.02, 0.49],
] as const;
function beam(size: V3) {
  const [w, h, d] = size;
  const { parts, box } = boxes(materials);
  const base = Math.min(0.012, h * 0.18);
  const edge = Math.min(0.009, h * 0.12, d * 0.14);
  box(1, [0, -h / 2 + base / 2, 0], [w, base, d], Math.min(0.003, base * 0.25), 2);
  box(0, [0, base / 2, 0], [w - 0.004, h - base, d - 0.003], edge, 3);
  for (const side of [-1, 1]) {
    box(1, [side * (w / 2 - 0.012), base / 2, 0], [0.024, h - base, d], edge, 3);
    for (const u of [0, 0.027])
      box(
        2,
        [side * (w / 2 - 0.049 - u), base / 2, 0],
        [0.014, h - base, d - 0.0004],
        Math.min(0.004, edge),
        2,
      );
  }
  const append: AppendMesh = (json, chunks, start, name) =>
    appendParts(json, chunks, start, name, materials, parts);
  return { append, model: portableProp('StepBeam', append) };
}
let recent: { key: string; value: ReturnType<typeof beam> } | undefined;
export function beamModel(obstacle: LowBox) {
  const size = obstacle.max.map((x, i) => +(x - obstacle.min[i]).toFixed(8)) as V3;
  const key = size.join(',');
  if (!recent || recent.key !== key) recent = { key, value: beam(size) };
  return recent.value;
}

export function attachBeam(p: Project, obstacle: LowBox): typeof beamId {
  if (p.props?.[beamId] || !vacant(p.tracks[beamId]))
    throw Error('The step beam slot is already in use. Keep the original prop on its own take.');
  const { model } = beamModel(obstacle);
  p.props = {
    ...projectProps(p),
    [beamId]: {
      name: obstacle.name,
      asset: model.hash,
      scale: 1,
      rotation: [0, 0, 0],
      offset: [0, 0, 0],
      visible: true,
    },
  };
  hydratePropTracks(p);
  const centre = new Vector3(...obstacle.min).lerp(new Vector3(...obstacle.max), 0.5);
  // Unparented prop tracks are still expressed in root space. Bind
  // the beam explicitly to the scene while the walker advances.
  const binding = new Matrix4().makeTranslation(centre).toArray();
  p.tracks[beamId] = {
    keys: [{ frame: 0, ...pose(centre.toArray()) }],
    spaces: [],
    interpolation: 'smooth',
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
  return beamId;
}
export function checkBeam(p: Project, obstacle: LowBox) {
  const binding = p.props?.[beamId];
  if (obstacle.prop !== beamId || !binding) return;
  const asset = beamModel(obstacle);
  if (asset.model.hash !== binding.asset)
    throw Error(
      'The step beam model and collision dimensions differ. Restore the original geometry.',
    );
  return asset;
}
interface Generated {
  id: ControlId;
  name: string;
  asset: PropAsset;
  append: AppendMesh;
  model: ReturnType<typeof portableProp>;
  fixed: boolean;
}

export function sceneProps(p: Project) {
  const props: Generated[] = caseProps(p).map((q) => ({
    ...q,
    model: caseAsset(),
    append: appendCase,
    fixed: false,
  }));
  const binding = p.props?.[beamId];
  if (binding?.visible)
    for (const o of p.physicalModel?.obstacles ?? []) {
      if ('min' in o && o.prop === beamId) {
        const { model, append } = checkBeam(p, o)!;
        props.push({ id: beamId, name: 'StepBeam', asset: binding, model, append, fixed: true });
      }
    }
  const door = p.physicalModel?.door;
  if (door) props.push(...doorProps(p, door));
  const stairs = p.physicalModel?.staircase;
  if (stairs) props.push(checkedFixture(p, stairAsset(stairs)));
  for (const load of p.physicalModel?.loads ?? [])
    if (load.spring) props.push(...padProps(p, load.spring, p.physicalModel?.floorY ?? 0));
  return props;
}

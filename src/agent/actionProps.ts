import { Matrix4, Vector3 } from 'three';
import { hydratePropTracks, projectProps } from '../core/assets';
import { matrix, pose, type Pose, type Project } from '../core/model';
import { appendParts, boxes, portableProp, vacant, type AppendMesh } from './generatedMesh';
import type { Staircase } from './treads';

export interface Fixture {
  id: `prop:${string}`;
  name: string;
  append: AppendMesh;
  model: ReturnType<typeof portableProp>;
}

/** Author ordinary prop tracks in the same inertial frame as the contacts.
 * The actor's root can then move without dragging the scenery. */
export function mountFixture(p: Project, fixture: Fixture, keys: (Pose & { frame: number })[]) {
  const { id, name, model } = fixture;
  if (p.props?.[id] || !vacant(p.tracks[id]))
    throw Error('Keep the existing ' + name + ' prop on its own take.');
  p.props = {
    ...projectProps(p),
    [id]: {
      name,
      asset: model.hash,
      scale: 1,
      rotation: [0, 0, 0],
      offset: [0, 0, 0],
      visible: true,
    },
  };
  hydratePropTracks(p);
  const binding = matrix(keys[0]).toArray();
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
export function checkedFixture(p: Project, fixture: Fixture) {
  const asset = p.props?.[fixture.id];
  if (!asset?.visible || asset.asset !== fixture.model.hash)
    throw Error(
      'Restore the visible ' +
        fixture.name +
        ' and its matching geometry before checking contacts.',
    );
  return { ...fixture, asset, fixed: true };
}

function buildStairs(q: Staircase): Fixture {
  const materials = [
    ['Limestone riser', 0xc8c6ba, 0.02, 0.67],
    ['Oiled oak', 0xb67749, 0.01, 0.47],
    ['Bronze nosing', 0x855737, 0.43, 0.36],
    ['Shadow gap', 0x3d3a36, 0.09, 0.62],
  ] as const;
  const { box, parts } = boxes(materials);
  const w = q.widthM;
  for (let i = 0; i < q.count; i++) {
    const top = q.riseM * (i + 1),
      depth = i === q.count - 1 ? q.landingM : q.runM;
    const front = q.runM * i,
      z = front + depth / 2;
    const cap = Math.min(q.riseM * 0.22, 0.032),
      gap = cap * 0.22;
    box(
      0,
      [0, (top - cap - gap) / 2, z + 0.003],
      [w - 0.012, top - cap - gap, depth - 0.006],
      0.003,
      1,
    );
    box(3, [0, top - cap - gap / 2, z + 0.005], [w - 0.02, gap, depth - 0.01], 0.0006);
    box(1, [0, top - cap / 2, z], [w, cap, depth - 0.0003], 0.003, 2);
    for (const offset of [0.016, 0.024])
      box(2, [0, top - 0.0008, front + offset], [w - 0.034, 0.0017, 0.004], 0.0005);
  }
  const name = 'Staircase';
  const append: AppendMesh = (json, chunks, start, label) =>
    appendParts(json, chunks, start, label, materials, parts);
  return { id: q.prop, name, append, model: portableProp(name, append) };
}
let cached: { key: string; value: Fixture } | undefined;
export function stairAsset(q: Staircase) {
  const key = [q.count, q.riseM, q.runM, q.widthM, q.landingM].join(',');
  if (cached?.key !== key) cached = { key, value: buildStairs(q) };
  return cached.value;
}
export function mountStairs(p: Project, q: Staircase, floor: number) {
  mountFixture(p, stairAsset(q), [{ frame: 0, ...pose([0, floor, q.startZ]) }]);
}

/** Check far corners so that tiny rotations and scale edits at the
 * origin cannot hide a large displacement at the top landing. */
export function stairMisalignment(q: Staircase, floor: number, world: Matrix4) {
  let worst = 0;
  for (const x of [-q.widthM / 2, q.widthM / 2])
    for (const y of [0, q.riseM * q.count])
      for (const z of [0, (q.count - 1) * q.runM + q.landingM]) {
        const v = new Vector3(x, y, z).applyMatrix4(world);
        worst = Math.max(worst, v.distanceTo(new Vector3(x, y + floor, z + q.startZ)));
      }
  return 1000 * worst;
}

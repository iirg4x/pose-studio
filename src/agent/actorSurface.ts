import { MathUtils, SkinnedMesh, Vector3 } from 'three';
import { skinSets } from '../scene/skinInfluences';

/** Gather the vertices actually drawn by an outfit, keeping UV seams
 * once unless the same position has different bone influences. */
export function skinPoints(mesh: SkinnedMesh, include?: (id: number) => boolean) {
  const geo = mesh.geometry;
  const used = new Set<string>();
  const ids: number[] = [];

  const v = new Vector3();
  const groups = skinSets(geo);
  const seen = new Set<number>();
  for (let i = 0; i < (geo.index?.count ?? geo.attributes.position.count); i++) {
    const id = geo.index ? geo.index.getX(i) : i;
    if (seen.has(id)) continue;
    seen.add(id);
    if (include && !include(id)) continue;
    v.fromBufferAttribute(geo.attributes.position, id);
    const weights = groups.flatMap(({ index, weight }) =>
      [0, 1, 2, 3].flatMap((k) =>
        weight.getComponent(id, k) ? [index.getComponent(id, k), weight.getComponent(id, k)] : [],
      ),
    );
    const key = v.toArray().concat(weights).join(',');
    if (used.has(key)) continue;
    ids.push(id);
    used.add(key);
  }

  if (ids.length < 4) throw Error('Empty skin region on ' + mesh.name);
  return (out: Vector3[]) => {
    for (let j = 0; j < ids.length; j++) {
      const a = out[j] ?? (out[j] = new Vector3());
      mesh.getVertexPosition(ids[j], a).applyMatrix4(mesh.matrixWorld);
    }
  };
}

/** Distance between support planes is a lower bound for distance
 * between the two mesh regions. Refine the separating direction with
 * closest support points, including vertical separation in flight. */
export function surfaceSeparation(a: Vector3[], b: Vector3[], sufficient = Infinity) {
  let v = a[0].clone().sub(b[0]),
    gap = -Infinity;
  for (let i = 0; i < 64; i++) {
    if (v.lengthSq() < 1e-16) return 0;
    const x = a.reduce((p, q) => (q.dot(v) < p.dot(v) ? q : p));
    const y = b.reduce((p, q) => (q.dot(v) > p.dot(v) ? q : p));
    const step = x.clone().sub(y);
    gap = Math.max(gap, step.dot(v) / v.length());
    if (gap >= sufficient || v.length() - gap < 0.00001) return gap;
    step.sub(v);
    const k = MathUtils.clamp(-step.dot(v) / (step.lengthSq() || 1), 0, 1);
    v.addScaledVector(step, k);
  }
  return gap;
}

import type { WeightResult } from './types';

// Sparse, absolute replacements. Unpainted vertices always use the voxel bind.
export type WeightPatch = [number, number, number, number, number, number, number, number, number];

export function applyPaint(base: WeightResult, patches: WeightPatch[]): WeightResult {
  if (!patches.length) return base;
  const indices = base.indices.slice(),
    weights = base.weights.slice();
  for (const p of patches) {
    const offset = p[0] * 4;
    for (let i = 0; i < 4; i++) {
      indices[offset + i] = p[i + 1];
      weights[offset + i] = p[i + 5];
    }
  }
  return { ...base, indices, weights };
}

const nextCorner = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);

// OBJ triangles and UV seams often have distinct indices on either side of
// an edge. Join exact reversed edge pairs, never merely nearby vertices.
function surface(points: Float32Array, triangles: Uint32Array) {
  const count = points.length / 3;
  const head = new Int32Array(count).fill(-1);
  const next = new Int32Array(triangles.length);
  const weld = new Uint32Array(count);
  for (let i = 0; i < count; i++) weld[i] = i;
  const bits = new Uint32Array(points.buffer, points.byteOffset, points.length);
  // Mix high bits before multiplication. Grid meshes often have identical
  // low mantissa bits on every coordinate.
  const hash = (i: number) => (points[i] === 0 ? 0 : bits[i] ^ (bits[i] >>> 16));
  function vertexHash(i: number) {
    const k = i * 3;
    return (
      Math.imul(hash(k), 73856093) ^
      Math.imul(hash(k + 1), 19349663) ^
      Math.imul(hash(k + 2), 83492791)
    );
  }
  function bucket(a: number, b: number) {
    const h = Math.imul(vertexHash(a), 31) ^ vertexHash(b);
    return ((h ^ (h >>> 16)) >>> 0) % count;
  }
  function equal(a: number, b: number) {
    return (
      a === b ||
      (points[a * 3] === points[b * 3] &&
        points[a * 3 + 1] === points[b * 3 + 1] &&
        points[a * 3 + 2] === points[b * 3 + 2])
    );
  }
  function root(i: number) {
    while (weld[i] !== i) {
      weld[i] = weld[weld[i]];
      i = weld[i];
    }
    return i;
  }
  edges: for (let i = 0; i < triangles.length; i++) {
    const a = triangles[i],
      b = triangles[nextCorner(i)];
    if (equal(a, b)) continue;
    const reverse = bucket(b, a);
    let previous = -1;
    for (let j = head[reverse]; j >= 0; previous = j, j = next[j]) {
      const c = triangles[j],
        d = triangles[nextCorner(j)];
      if (!equal(b, c) || !equal(a, d)) continue;
      if (a !== d) weld[root(a)] = root(d);
      if (b !== c) weld[root(b)] = root(c);
      // Keep only unmatched half-edges. This also prevents stitching a
      // coincident edge onto an already complete pair of faces.
      if (previous < 0) head[reverse] = next[j];
      else next[previous] = next[j];
      continue edges;
    }
    const key = bucket(a, b);
    next[i] = head[key];
    head[key] = i;
  }
  // Reuse the hash buckets as compact vertex-to-triangle incidence lists.
  head.fill(-1);
  for (let i = 0; i < count; i++) weld[i] = root(i);
  for (let i = 0; i < triangles.length; i++) {
    const vertex = weld[triangles[i]];
    next[i] = head[vertex];
    head[vertex] = i;
  }
  return { triangles, head, next, weld };
}

const surfaces = new WeakMap<Float32Array, ReturnType<typeof surface>>();

// Multi-source shortest paths give each vertex one dab at the nearest sample
// along the surface, independent of pointer sampling rate or duplicate seeds.
function brush(points: Float32Array, triangles: Uint32Array, seeds: number[], radius: number) {
  let graph = surfaces.get(points);
  if (graph?.triangles !== triangles) {
    graph = surface(points, triangles);
    surfaces.set(points, graph);
  }
  const { head, next, weld } = graph;
  const distance = new Map<number, number>();
  const heap: { vertex: number; d: number }[] = [];
  function visit(vertex: number, d: number) {
    if (d >= radius || d >= (distance.get(vertex) ?? Infinity)) return;
    distance.set(vertex, d);
    let i = heap.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].d <= d) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = { vertex, d };
  }
  for (const id of seeds)
    if (Number.isInteger(id) && id >= 0 && id < weld.length) visit(weld[id], 0);
  while (heap.length) {
    const { vertex, d } = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      while (i * 2 + 1 < heap.length) {
        let child = i * 2 + 1;
        if (child + 1 < heap.length && heap[child + 1].d < heap[child].d) child++;
        if (heap[child].d >= last.d) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = last;
    }
    if (distance.get(vertex) !== d) continue;
    const a = vertex * 3;
    for (let i = head[vertex]; i >= 0; i = next[i]) {
      // Apply the same stroke to every copy of a split vertex.
      distance.set(triangles[i], d);
      for (let j = nextCorner(i); j !== i; j = nextCorner(j)) {
        const b = triangles[j] * 3;
        const x = points[b] - points[a],
          y = points[b + 1] - points[a + 1],
          z = points[b + 2] - points[a + 2];
        visit(weld[triangles[j]], d + Math.sqrt(x * x + y * y + z * z));
      }
    }
  }
  return distance;
}

function adjust(
  base: WeightResult,
  vertex: number,
  current: WeightPatch | undefined,
  joint: number,
  delta: number,
) {
  const offset = 4 * vertex;
  const others: { id: number; weight: number }[] = [];
  function read(p?: WeightPatch) {
    let selected = 0;
    for (let i = 0; i < 4; i++) {
      const id = p ? p[i + 1] : base.indices[offset + i];
      const weight = p ? p[i + 5] : base.weights[offset + i];
      if (id === joint) selected += weight;
      else if (weight > 0) others.push({ id, weight });
    }
    return selected;
  }
  const old = read(current);
  // Snap Float32 residue after a matching erase so a nearly empty slot is
  // available to the next joint.
  const target = old + delta;
  const weight = target < 1e-7 ? 0 : target > 1 - 1e-7 ? 1 : target;
  if (weight === old) return current;
  // Restore the original mix when erasing a fully painted vertex. If the
  // bind itself was rigid, every editor rig has a root and at least one child.
  if (!others.length && current) read();
  if (!others.length) others.push({ id: joint === 0 ? 1 : 0, weight: 1 });
  const rank = (a: (typeof others)[number], b: (typeof others)[number]) =>
    b.weight - a.weight || a.id - b.id;
  others.sort(rank);
  if (others.length > 3) others.length = 3;
  const sum = others.reduce((s, w) => s + w.weight, 0);
  for (const other of others) other.weight = (other.weight * (1 - weight)) / sum;
  if (weight) others.push({ id: joint, weight });
  others.sort(rank);
  const patch: WeightPatch = [vertex, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < others.length; i++)
    if (others[i].weight > 0) {
      patch[i + 1] = others[i].id;
      patch[i + 5] = others[i].weight;
    }
  // An inverse stroke that returns to the bind should follow future rebinds.
  for (let i = 0; i < 4; i++) {
    const original = base.weights[offset + i];
    if (
      original > 0 &&
      !others.some((w) => w.id === base.indices[offset + i] && Math.abs(w.weight - original) < 1e-7)
    )
      return patch;
  }
  return undefined;
}

export function paintWeights(
  positions: Float32Array,
  triangles: Uint32Array,
  base: WeightResult,
  patches: WeightPatch[],
  joint: number,
  seeds: number[],
  radius: number,
  delta: number,
): WeightPatch[] {
  if (!seeds.length || !Number.isFinite(radius) || radius <= 0 || !Number.isFinite(delta) || !delta)
    return patches;
  if (!Number.isInteger(joint) || joint < 0 || joint >= 128) throw Error('Invalid paint joint.');
  const stroke = brush(positions, triangles, seeds, radius);
  const merged = new Map<number, WeightPatch>();
  for (const patch of patches) merged.set(patch[0], patch);
  let changed = false;
  for (const [vertex, d] of stroke) {
    const t = 1 - d / radius;
    const current = merged.get(vertex);
    const result = adjust(base, vertex, current, joint, delta * t * t * (3 - 2 * t));
    if (result === current) continue;
    changed = true;
    if (result) merged.set(vertex, result);
    else merged.delete(vertex);
  }
  return changed ? Array.from(merged.values()) : patches;
}

import type { Joint, WeightResult } from './types';

type Field = Pick<WeightResult, 'indices' | 'weights'>;
const next = (c: number) => (c % 3 === 2 ? c - 2 : c + 1);
const prev = (c: number) => (c % 3 === 0 ? c + 2 : c - 1);

// Hash the exact Float32 triples. Keep the hash table in typed arrays since
// an unindexed OBJ can contain millions of repeated corners.
function positionIds(p: Float32Array) {
  const count = p.length / 3;
  const bits = new Uint32Array(p.buffer, p.byteOffset, p.length);
  const hash = (i: number) => (p[i] === 0 ? 0 : bits[i]); // +0 and -0 coincide
  const slots = new Uint32Array(Math.ceil(count * 1.5) + 1);
  const ids = new Uint32Array(count);
  const shared = new Uint8Array(count);
  for (let v = 0; v < count; v++) {
    const i = v * 3;
    if (!Number.isFinite(p[i] + p[i + 1] + p[i + 2]))
      throw Error('Invalid vertex in skin refinement.');
    const key =
      Math.imul(hash(i), 73856093) ^
      Math.imul(hash(i + 1), 19349663) ^
      Math.imul(hash(i + 2), 83492791);
    let k = ((key ^ (key >>> 16)) >>> 0) % slots.length;
    while (slots[k]) {
      const j = (slots[k] - 1) * 3;
      if (p[i] === p[j] && p[i + 1] === p[j + 1] && p[i + 2] === p[j + 2]) break;
      k = (k + 1) % slots.length;
    }
    if (!slots[k]) slots[k] = v + 1;
    ids[v] = slots[k] - 1;
    if (ids[v] !== v) shared[ids[v]] = 1;
  }
  return { ids, shared };
}

// Store incident corners as one linked list per node. Reuse this storage
// for the diffusion graph after matching seams.
function incidentCorners(tri: Uint32Array, node: Uint32Array, head: Int32Array, link: Int32Array) {
  head.fill(-1);
  for (let c = 0; c < tri.length; c++) {
    if (tri[c] >= node.length) throw Error('Invalid face in skin refinement.');
    const id = node[tri[c]];
    link[c] = head[id];
    head[id] = c;
  }
}

// Collapse a split vertex only across a uniquely paired, oppositely wound
// edge. A single point of contact or a narrow gap cannot join two shells.
function seamNodes(p: Float32Array, tri: Uint32Array, head: Int32Array, link: Int32Array) {
  const { ids, shared } = positionIds(p);
  const node = new Uint32Array(ids.length);
  for (let v = 0; v < node.length; v++) node[v] = v;
  if (!shared.includes(1)) return node;
  incidentCorners(tri, ids, head, link);

  const root = (v: number) => {
    while (node[v] !== v) {
      node[v] = node[node[v]];
      v = node[v];
    }
    return v;
  };
  const incoming = new Map<number, number>();
  const outgoing = new Map<number, number>();
  for (let v = 0; v < node.length; v++) {
    if (!shared[v]) continue;
    incoming.clear();
    outgoing.clear();
    for (let c = head[v]; c >= 0; c = link[c]) {
      const a = ids[tri[prev(c)]],
        b = ids[tri[next(c)]];
      if (a === v || b === v || a === b) continue;
      incoming.set(a, incoming.has(a) ? -1 : c);
      outgoing.set(b, outgoing.has(b) ? -1 : c);
    }
    for (const [neighbor, a] of incoming) {
      const b = outgoing.get(neighbor);
      if (a < 0 || b === undefined || b < 0 || ids[tri[next(a)]] === ids[tri[prev(b)]]) continue;
      const left = root(tri[a]),
        right = root(tri[b]);
      node[Math.max(left, right)] = Math.min(left, right);
    }
  }
  for (let v = 0; v < node.length; v++) node[v] = root(v);
  return node;
}

// Positive cotangent conductance on the edge opposite each corner. This
// accounts for edge length and triangle shape without letting obtuse angles
// produce negative influences. Degenerate triangles conduct no heat.
function cotangents(p: Float32Array, tri: Uint32Array) {
  const cot = new Float32Array(tri.length);
  for (let c = 0; c < tri.length; c += 3) {
    const a = tri[c] * 3,
      b = tri[c + 1] * 3,
      d = tri[c + 2] * 3;
    const ux = p[b] - p[a],
      uy = p[b + 1] - p[a + 1],
      uz = p[b + 2] - p[a + 2];
    const vx = p[d] - p[a],
      vy = p[d + 1] - p[a + 1],
      vz = p[d + 2] - p[a + 2];
    const area = Math.sqrt(
      (uy * vz - uz * vy) ** 2 + (uz * vx - ux * vz) ** 2 + (ux * vy - uy * vx) ** 2,
    );
    if (!area) continue;
    const dot = ux * vx + uy * vy + uz * vz;
    cot[c] = Math.max(0, Math.min(100, dot / area));
    cot[c + 1] = Math.max(0, Math.min(100, (ux * ux + uy * uy + uz * uz - dot) / area));
    cot[c + 2] = Math.max(0, Math.min(100, (vx * vx + vy * vy + vz * vz - dot) / area));
  }
  return cot;
}

function field(count: number): Field {
  return { indices: new Uint16Array(count * 4), weights: new Float32Array(count * 4) };
}

// One reusable accumulator, independent of vertex count. Retain only the
// four strongest distinct influences at each iteration, with stable ties.
function mixer(count: number) {
  const score = new Float64Array(count);
  const touched: number[] = [];
  function add(source: Field, v: number, scale: number) {
    if (!(scale > 0)) return;
    for (let i = v * 4; i < v * 4 + 4; i++) {
      const id = source.indices[i],
        w = source.weights[i] * scale;
      if (id >= count || !(w > 0) || !Number.isFinite(w)) continue;
      if (!score[id]) touched.push(id);
      score[id] += w;
    }
  }
  function write(dest: Field, v: number) {
    const offset = v * 4;
    touched.sort((a, b) => score[b] - score[a] || a - b);
    const n = Math.min(4, touched.length);
    let sum = 0;
    for (let j = 0; j < n; j++) sum += score[touched[j]];
    for (let j = 0; j < 4; j++) {
      dest.indices[offset + j] = j < n ? touched[j] : 0;
      dest.weights[offset + j] = j < n ? score[touched[j]] / sum : 0;
    }
    for (const id of touched) score[id] = 0;
    touched.length = 0;
  }
  return { add, write };
}

function copy(src: Field, from: number, dst: Field, to: number) {
  for (let k = 0; k < 4; k++) {
    dst.indices[to * 4 + k] = src.indices[from * 4 + k];
    dst.weights[to * 4 + k] = src.weights[from * 4 + k];
  }
}

// Only needed for an entirely unweighted region that no valid neighbor reaches.
// Respect the same parent-owns-segment convention as the voxel binding.
function nearestOwner(p: Float32Array, v: number, joints: Joint[]) {
  let owner = 0,
    best = Infinity;
  for (let i = 0; i < joints.length; i++) {
    const j = joints[i],
      parent = j.parent < 0 ? i : j.parent;
    const start = joints[parent]?.position;
    if (!start) continue;
    const x = p[v * 3] - start[0],
      y = p[v * 3 + 1] - start[1],
      z = p[v * 3 + 2] - start[2];
    const a = j.position[0] - start[0],
      b = j.position[1] - start[1],
      c = j.position[2] - start[2];
    const length2 = a * a + b * b + c * c;
    const t = length2 ? Math.max(0, Math.min(1, (x * a + y * b + z * c) / length2)) : 0;
    const d = (x - t * a) ** 2 + (y - t * b) ** 2 + (z - t * c) ** 2;
    if (d < best) {
      best = d;
      owner = parent;
    }
  }
  return owner;
}

/** Optional, mesh-space screened heat solve after voxel binding. The original
 * field is the data term, with less trust in ambiguous blends. Bindings with
 * no voxel seed still retain their diagnostic fallback count. */
export function refineWeights(
  positions: Float32Array,
  triangles: Uint32Array,
  joints: Joint[],
  binding: WeightResult,
): WeightResult {
  const count = positions.length / 3;
  if (
    !Number.isInteger(count) ||
    !count ||
    triangles.length % 3 ||
    !joints.length ||
    joints.length > 65535 ||
    binding.weights.length !== count * 4 ||
    binding.indices.length !== count * 4
  )
    throw Error('Skin refinement needs matching vertices, triangles, joints and weights.');
  const head = new Int32Array(count),
    link = new Int32Array(triangles.length);
  const node = seamNodes(positions, triangles, head, link);
  const mix = mixer(joints.length);
  const target = field(count);
  // Average split UV and normal copies into a single constraint.
  head.fill(-1);
  const sibling = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    sibling[i] = head[node[i]];
    head[node[i]] = i;
  }
  for (let i = 0; i < count; i++)
    if (node[i] === i) {
      for (let v = head[i]; v >= 0; v = sibling[v]) mix.add(binding, v, 1);
      mix.write(target, i);
    }
  incidentCorners(triangles, node, head, link);
  const cot = cotangents(positions, triangles);
  const conductivity = new Float32Array(count);
  const smoothing = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    const strongest = target.weights[v * 4];
    if (node[v] !== v || strongest >= 0.98) continue;
    let total = 0;
    for (let c = head[v]; c >= 0; c = link[c]) total += cot[next(c)] + cot[prev(c)];
    if (!total) continue;
    // The data term limits blurring at a bend. A known rigid attachment
    // remains fixed. An empty vertex trusts only its neighbors.
    smoothing[v] = strongest ? 0.85 * (1 - (strongest / 0.98) ** 5) : 1;
    conductivity[v] = smoothing[v] / total;
  }
  const buffers = [field(count), field(count)];
  let current = target;
  // Damped Jacobi avoids order dependence on reindexed or mirrored meshes.
  for (let pass = 0; pass < 8; pass++) {
    const out = buffers[pass % 2];
    for (let v = 0; v < count; v++) {
      if (node[v] !== v) continue;
      if (!conductivity[v]) {
        if (pass < 2) copy(target, v, out, v);
        continue;
      }
      mix.add(current, v, 1);
      mix.add(target, v, 1 - smoothing[v]);
      for (let c = head[v]; c >= 0; c = link[c]) {
        const a = next(c),
          b = prev(c);
        mix.add(current, node[triangles[a]], cot[b] * conductivity[v]);
        mix.add(current, node[triangles[b]], cot[a] * conductivity[v]);
      }
      mix.write(out, v);
    }
    current = out;
  }

  // Each canonical node precedes its copies.
  for (let v = 0; v < count; v++) {
    if (node[v] !== v) copy(current, node[v], current, v);
    else if (!current.weights[v * 4]) {
      current.indices[v * 4] = nearestOwner(positions, v, joints);
      current.weights[v * 4] = 1;
    }
  }
  return { ...binding, ...current };
}

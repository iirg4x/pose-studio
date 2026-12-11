import type { Joint, Vec3, WeightResult } from './types';

type Volume = {
  cells: Uint8Array;
  nx: number;
  ny: number;
  nz: number;
  size: number;
  origin: Vec3;
};

// Clip a convex polygon against one side of an axis-aligned slab. Buffers
// hold interleaved xyz coordinates, and are shared across every triangle.
function clip(
  src: Float64Array,
  n: number,
  dst: Float64Array,
  axis: number,
  plane: number,
  sign: number,
) {
  let count = 0;
  for (let j = n - 3, i = 0; i < n; j = i, i += 3) {
    const a = (src[j + axis] - plane) * sign,
      b = (src[i + axis] - plane) * sign;
    if (a < 0 !== b < 0) {
      const t = a / (a - b);
      for (let k = 0; k < 3; k++) dst[count++] = src[j + k] + t * (src[i + k] - src[j + k]);
    }
    if (b >= 0) for (let k = 0; k < 3; k++) dst[count++] = src[i + k];
  }
  return count;
}

function rasterize(grid: Volume, positions: Float32Array, triangles: Uint32Array) {
  const { cells, nx, ny, size, origin } = grid;
  const triangle = new Float64Array(9);
  // At most one vertex is added per clipping plane, including boundary ties.
  const scratch = new Float64Array(24),
    slab = new Float64Array(24),
    column = new Float64Array(24);
  const stride = nx * ny;
  for (let f = 0; f < triangles.length; f += 3) {
    for (let i = 0; i < 3; i++) {
      const v = triangles[f + i] * 3;
      if (v >= positions.length) throw Error('Mesh triangle refers to a missing vertex.');
      for (let k = 0; k < 3; k++) triangle[3 * i + k] = (positions[v + k] - origin[k]) / size;
    }
    const minX = Math.floor(Math.min(triangle[0], triangle[3], triangle[6]));
    const maxX = Math.floor(Math.max(triangle[0], triangle[3], triangle[6]));
    for (let x = minX; x <= maxX; x++) {
      let n = clip(triangle, 9, scratch, 0, x, 1);
      n = clip(scratch, n, slab, 0, x + 1, -1);
      let minY = Infinity,
        maxY = -Infinity;
      for (let i = 1; i < n; i += 3) {
        minY = Math.min(minY, slab[i]);
        maxY = Math.max(maxY, slab[i]);
      }
      for (let y = Math.floor(minY); y <= maxY; y++) {
        let m = clip(slab, n, scratch, 1, y, 1);
        m = clip(scratch, m, column, 1, y + 1, -1);
        let minZ = Infinity,
          maxZ = -Infinity;
        for (let i = 2; i < m; i += 3) {
          minZ = Math.min(minZ, column[i]);
          maxZ = Math.max(maxZ, column[i]);
        }
        for (let z = Math.floor(minZ); z <= maxZ; z++) cells[x + y * nx + z * stride] = 1;
      }
    }
  }
}

function fillInterior({ cells, nx, ny }: Volume) {
  // A guaranteed air border surrounds the model. Stepping across an x/y
  // row boundary here only ever joins two points on that exterior border.
  const queue = new Uint32Array(cells.length);
  let head = 0,
    tail = 0;
  const visit = (i: number) => {
    if (cells[i] === 0) {
      cells[i] = 2;
      queue[tail++] = i;
    }
  };
  visit(0);
  while (head < tail) {
    const i = queue[head++];
    visit(i - 1);
    visit(i + 1);
    visit(i - nx);
    visit(i + nx);
    visit(i - nx * ny);
    visit(i + nx * ny);
  }
  for (let i = 0; i < cells.length; i++) cells[i] = cells[i] === 2 ? 0 : 1;
}

/** Conservative surface coverage followed by an exterior flood. Open meshes
 * retain their rasterized shell. index = x + nx * (y + ny * z), x first. */
export function voxelize(
  positions: Float32Array,
  triangles: Uint32Array,
  resolution: number,
): Volume {
  if (!positions.length || positions.length % 3 || !triangles.length || triangles.length % 3)
    throw Error('Expected an indexed triangle mesh.');
  if (!Number.isFinite(resolution)) throw Error('Invalid voxel resolution.');
  const limit = Math.min(128, Math.max(8, Math.round(resolution)));
  const lo: Vec3 = [Infinity, Infinity, Infinity],
    hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3,
      v = positions[i];
    if (!Number.isFinite(v)) throw Error('Mesh contains a non-finite vertex.');
    lo[axis] = Math.min(lo[axis], v);
    hi[axis] = Math.max(hi[axis], v);
  }
  const extent = hi.map((v, i) => v - lo[i]);
  const size = Math.max(...extent) / (limit - 1);
  if (!size) throw Error('Mesh has no spatial extent.');
  const [nx, ny, nz] = extent.map((d) => Math.min(limit - 1, Math.ceil(d / size)) + 3);
  // Center the mesh in the usable cells, including the half cell at each end.
  const origin: Vec3 = [
    lo[0] - (nx * size - extent[0]) / 2,
    lo[1] - (ny * size - extent[1]) / 2,
    lo[2] - (nz * size - extent[2]) / 2,
  ];
  const grid: Volume = { nx, ny, nz, size, origin, cells: new Uint8Array(nx * ny * nz) };
  rasterize(grid, positions, triangles);
  fillInterior(grid);
  return grid;
}

type Segment = { joint: number; start: Vec3; delta: Vec3; lengthSquared: number };
function pointInGrid(position: Vec3, volume: Volume): Vec3 {
  const { size, origin } = volume;
  return [
    (position[0] - origin[0]) / size,
    (position[1] - origin[1]) / size,
    (position[2] - origin[2]) / size,
  ];
}

function rigSegments(joints: Joint[], grid: Volume) {
  if (!joints.length || joints.length > 65535) throw Error('Expected between 1 and 65535 joints.');
  const points = joints.map(({ position }) => {
    const point = pointInGrid(position, grid);
    if (!point.every(Number.isFinite)) throw Error('A joint position is invalid.');
    return point;
  });
  const visited = new Uint8Array(joints.length);
  for (let i = 0; i < joints.length; i++) {
    let p = i;
    while (p !== -1 && visited[p] !== 2) {
      if (visited[p] === 1 || !joints[p] || !Number.isInteger(p))
        throw Error('Invalid joint hierarchy.');
      visited[p] = 1;
      p = joints[p].parent;
    }
    for (p = i; p !== -1 && visited[p] === 1; p = joints[p].parent) visited[p] = 2;
  }
  // A child ends its parent's bone. Rotating the child affects the next
  // segment, so tip nodes do not steal skin from their own parents.
  const parents = new Set(joints.map((j) => j.parent));
  const segments: Segment[] = [];
  joints.forEach(({ parent }, i) => {
    if (parent === -1 && parents.has(i)) return;
    const joint = parent === -1 ? i : parent;
    const start = points[joint],
      end = points[i];
    const delta: Vec3 = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
    segments.push({
      joint,
      start,
      delta,
      lengthSquared: delta[0] ** 2 + delta[1] ** 2 + delta[2] ** 2,
    });
  });
  return segments;
}
function distanceSquared(
  { start, delta, lengthSquared }: Segment,
  x: number,
  y: number,
  z: number,
) {
  x -= start[0];
  y -= start[1];
  z -= start[2];
  const dot = x * delta[0] + y * delta[1] + z * delta[2];
  const t = lengthSquared ? Math.min(1, Math.max(0, dot / lengthSquared)) : 0;
  return (x - delta[0] * t) ** 2 + (y - delta[1] * t) ** 2 + (z - delta[2] * t) ** 2;
}

// A segment meets each cell at an endpoint or a grid plane. Visit both sides
// of each crossing so a bone on a symmetry plane seeds both sides equally.
function seed(grid: Volume, bone: Segment, add: (i: number, d: number) => void) {
  const { nx, ny, nz } = grid,
    { start, delta } = bone;
  const dimensions = [nx, ny, nz];
  const epsilon = 1e-8;
  function mark(t: number) {
    const px = start[0] + delta[0] * t,
      py = start[1] + delta[1] * t,
      pz = start[2] + delta[2] * t;
    if (px < 0 || py < 0 || pz < 0 || px >= nx || py >= ny || pz >= nz) return;
    for (let z = Math.floor(pz - epsilon); z <= pz + epsilon; z++)
      for (let y = Math.floor(py - epsilon); y <= py + epsilon; y++)
        for (let x = Math.floor(px - epsilon); x <= px + epsilon; x++) {
          const cell = x + nx * (y + ny * z);
          if (!grid.cells[cell]) continue;
          const d = Math.sqrt(distanceSquared(bone, x + 0.5, y + 0.5, z + 0.5));
          add(cell, Math.round(16 * d));
        }
  }
  mark(0);
  mark(1);
  for (let axis = 0; axis < 3; axis++) {
    const p = start[axis],
      v = delta[axis];
    if (v === 0) continue;
    const first = Math.max(1, Math.ceil(Math.min(p, p + v)));
    const last = Math.min(dimensions[axis] - 1, Math.max(p, p + v));
    for (let plane = first; plane <= last; plane++) mark((plane - p) / v);
  }
}

// At each cell only the four closest distinct owners can contribute. A fifth
// cannot overtake them by continuing along the same path. Store no per-joint
// volumes, even on rigs with many joints.
function geodesics(grid: Volume, bones: Segment[]) {
  const { cells, nx, ny } = grid;
  const occupied = cells.reduce((n, v) => n + v, 0);
  const offsets = new Int32Array(cells.length).fill(-1),
    cellOf = new Uint32Array(occupied);
  for (let i = 0, j = 0; i < cells.length; i++)
    if (cells[i]) {
      offsets[i] = j * 4;
      cellOf[j++] = i;
    }

  const distance = new Uint32Array(occupied * 4).fill(0xffffffff);
  const owner = new Uint16Array(occupied * 4);
  const worst = new Uint32Array(occupied).fill(0xffffffff);
  // Dial queue. A step costs at most 28 sixteenths of a voxel, so 32
  // rotating buckets suffice. Replaced entries are skipped when popped.
  const buckets: number[][] = Array.from({ length: 32 }, () => []);
  let pending = 0;
  const visit = (index: number, joint: number, d: number) => {
    const offset = offsets[index];
    if (offset < 0 || d >= worst[offset >> 2]) return;
    let slot = offset;
    for (let k = offset; k < offset + 4; k++) {
      if (distance[k] === 0xffffffff) {
        slot = k;
        break;
      }
      if (owner[k] === joint) {
        if (distance[k] <= d) return;
        slot = k;
        break;
      }
      if (distance[k] > distance[slot]) slot = k;
    }
    distance[slot] = d;
    owner[slot] = joint;
    worst[offset >> 2] = Math.max(
      distance[offset],
      distance[offset + 1],
      distance[offset + 2],
      distance[offset + 3],
    );
    buckets[d & 31].push(slot);
    pending++;
  };
  for (const bone of bones) seed(grid, bone, (i, d) => visit(i, bone.joint, d));

  const stride = nx * ny;
  const faces = [1, -1, nx, -nx, stride, -stride];
  // A diagonal cannot bridge a gap between separate shells. Require a
  // face-connected route through the intermediate cells of that same cube.
  const edges: number[][] = [],
    corners: number[][] = [];
  for (let axis = 0; axis < 3; axis++)
    for (let b = axis + 1; b < 3; b++) {
      for (const a of [-1, 1])
        for (const c of [-1, 1]) edges.push([faces[axis * 2] * a, faces[b * 2] * c]);
    }
  for (const a of [-1, 1])
    for (const b of [-nx, nx]) for (const c of [-stride, stride]) corners.push([a, b, c]);
  for (let cost = 0; pending; cost++) {
    const bucket = buckets[cost & 31];
    for (let j = 0; j < bucket.length; j++) {
      const s = bucket[j];
      pending--;
      if (distance[s] !== cost) continue;
      const from = cellOf[s >> 2],
        joint = owner[s];
      for (const step of faces) visit(from + step, joint, cost + 16);
      for (const edge of edges) {
        const a = edge[0],
          b = edge[1];
        if (cells[from + a] || cells[from + b]) visit(from + a + b, joint, cost + 23);
      }
      for (const corner of corners) {
        const a = from + corner[0],
          b = from + corner[1],
          c = from + corner[2];
        if (
          (cells[a] && (cells[a + corner[1]] || cells[a + corner[2]])) ||
          (cells[b] && (cells[b + corner[0]] || cells[b + corner[2]])) ||
          (cells[c] && (cells[c + corner[0]] || cells[c + corner[1]]))
        ) {
          visit(a + corner[1] + corner[2], joint, cost + 28);
        }
      }
    }
    bucket.length = 0;
  }
  return { distance, owner, offsets, occupied };
}

function strength(squared: number) {
  // Inverse fourth-power falloff, softened within half a cell at shared pivots.
  const denominator = squared + 0.25;
  return 1 / (denominator * denominator);
}

/** Bind in mesh space. Each vertex receives up to four normalized influences.
 * Unreached components (such as floating accessories) use segment distances
 * and are counted so the caller can flag them for manual review. */
export function voxelWeights(
  positions: Float32Array,
  triangles: Uint32Array,
  joints: Joint[],
  resolution: number,
): WeightResult {
  const grid = voxelize(positions, triangles, resolution);
  const bones = rigSegments(joints, grid);
  const { distance, owner, offsets, occupied } = geodesics(grid, bones);
  const { nx, ny, size, origin } = grid;
  const indices = new Uint16Array((positions.length / 3) * 4);
  const weights = new Float32Array(indices.length);
  const scores = new Float64Array(joints.length);
  const used: number[] = [];
  const stride = nx * ny;
  const corners = [0, 1, nx, nx + 1, stride, stride + 1, stride + nx, stride + nx + 1];
  let fallbackVertices = 0;

  for (let v = 0, out = 0; v < positions.length; v += 3, out += 4) {
    const x = (positions[v] - origin[0]) / size,
      y = (positions[v + 1] - origin[1]) / size,
      z = (positions[v + 2] - origin[2]) / size;
    const X = Math.floor(x - 0.5),
      Y = Math.floor(y - 0.5),
      Z = Math.floor(z - 0.5);
    const dx = x - 0.5 - X,
      dy = y - 0.5 - Y,
      dz = z - 0.5 - Z;
    const base = X + nx * (Y + ny * Z);
    const containing = Math.floor(x) - X + 2 * (Math.floor(y) - Y) + 4 * (Math.floor(z) - Z);
    const source = offsets[base + corners[containing]];
    if (source >= 0 && distance[source] !== 0xffffffff) {
      // Keep interpolation in the face-connected part of this 2x2x2 cube.
      let mask = 0;
      for (let c = 0; c < 8; c++) if (offsets[base + corners[c]] >= 0) mask |= 1 << c;
      let reach = 1 << containing;
      while (reach !== mask) {
        const next =
          mask &
          (reach |
            ((reach & 0x55) << 1) |
            ((reach & 0xaa) >> 1) |
            ((reach & 0x33) << 2) |
            ((reach & 0xcc) >> 2) |
            ((reach & 0xf) << 4) |
            (reach >> 4));
        if (next === reach) break;
        reach = next;
      }
      for (let c = 0; c < 8; c++) {
        if (!(reach & (1 << c))) continue;
        const factor = (c & 1 ? dx : 1 - dx) * (c & 2 ? dy : 1 - dy) * (c & 4 ? dz : 1 - dz);
        if (factor <= 0) continue;
        const offset = offsets[base + corners[c]];
        for (let k = offset; k < offset + 4 && distance[k] !== 0xffffffff; k++) {
          const joint = owner[k];
          if (!scores[joint]) used.push(joint);
          scores[joint] += factor * strength((distance[k] / 16) ** 2);
        }
      }
    }
    if (!used.length) {
      fallbackVertices++;
      for (const bone of bones) {
        const score = strength(distanceSquared(bone, x, y, z));
        if (!scores[bone.joint]) used.push(bone.joint);
        scores[bone.joint] = Math.max(score, scores[bone.joint]);
      }
    }
    used.sort((a, b) => scores[b] - scores[a] || a - b);
    let total = 0;
    const n = Math.min(4, used.length);
    for (let k = 0; k < n; k++) {
      indices[out + k] = used[k];
      total += scores[used[k]];
    }
    for (let k = 0; k < n; k++)
      weights[out + k] = total ? scores[used[k]] / total : Number(k === 0);
    for (const joint of used) scores[joint] = 0;
    used.length = 0;
  }
  return { indices, weights, fallbackVertices, occupiedVoxels: occupied };
}

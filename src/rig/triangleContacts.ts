import { Vector3 } from 'three';
import type { Vec3 } from './types';

type Mesh = { positions: Float32Array; triangles: Uint32Array };
export type TriangleContact = {
  a: number;
  b: number;
  normal: Vec3;
  depth: number;
  external: boolean;
};

// Bisect along the widest spread of triangle centroids. Keeping the final
// level left-packed lets the refit visit contiguous nodes with no pointers.
function spatialOrder({ positions, triangles }: Mesh) {
  if (positions.length % 3 || triangles.length % 3)
    throw Error('Expected an indexed triangle mesh.');
  const count = triangles.length / 3;
  const centers = new Float32Array(triangles.length);
  const indices = new Uint32Array(count),
    order = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    indices[i] = i;
    const a = 3 * triangles[i * 3],
      b = 3 * triangles[i * 3 + 1],
      c = 3 * triangles[i * 3 + 2];
    for (let k = 0; k < 3; k++) {
      const center = (positions[a + k] + positions[b + k] + positions[c + k]) / 3;
      if (!Number.isFinite(center)) throw Error('Invalid collision triangle.');
      centers[i * 3 + k] = center;
    }
  }
  function split(node: number, start: number, size: number) {
    if (size === 1) {
      order[node - count] = indices[start];
      return;
    }
    let widest = -1,
      axis = 0;
    for (let k = 0; k < 3; k++) {
      let lo = Infinity,
        hi = -Infinity;
      for (let i = start; i < start + size; i++) {
        const x = centers[3 * indices[i] + k];
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
      if (hi - lo > widest) {
        axis = k;
        widest = hi - lo;
      }
    }
    indices
      .subarray(start, start + size)
      .sort((a, b) => centers[3 * a + axis] - centers[3 * b + axis]);
    const half = 2 ** (Math.floor(Math.log2(size)) - 1);
    const left = Math.min(2 * half, size - half);
    split(node * 2, start, left);
    split(node * 2 + 1, start + left, size - left);
  }
  if (count) split(1, 0, count);
  return order;
}

// Linear binary BVH. A node's children are at 2i and 2i+1, leaves start at
// faceCount. Refit bounds in place after skinning without rebuilding or sorting.
function hierarchy(mesh: Mesh) {
  const { triangles } = mesh;
  const order = spatialOrder(mesh),
    n = order.length;
  const box = new Float32Array(12 * n);
  function refit(points: Float32Array) {
    for (let i = 0; i < n; i++) {
      const id = 3 * order[i];
      const a = 3 * triangles[id],
        b = 3 * triangles[id + 1],
        c = 3 * triangles[id + 2];
      const j = (n + i) * 6;
      for (let k = 0; k < 3; k++) {
        const x = points[a + k],
          y = points[b + k],
          z = points[c + k];
        box[j + k] = Math.min(x, y, z);
        box[j + k + 3] = Math.max(x, y, z);
      }
    }
    for (let i = n - 1; i >= 1; i--) {
      const j = i * 6,
        left = 2 * j;
      for (let k = 0; k < 3; k++) {
        box[j + k] = Math.min(box[left + k], box[left + k + 6]);
        box[j + k + 3] = Math.max(box[left + k + 3], box[left + k + 9]);
      }
    }
  }
  return { order, n, box, triangles, refit };
}
type Hierarchy = ReturnType<typeof hierarchy>;

// Exporters duplicate vertices along UV seams, hard edges, and material
// boundaries. Weld in rest space only, never when moving limbs touch.
function weld(rest: Float32Array, triangles: Uint32Array) {
  const vertices = new Map<string, number>();
  const ids = new Uint32Array(rest.length / 3);
  for (let i = 0; i < rest.length; i += 3) {
    const key = [
      Math.round(rest[i] * 1e6),
      Math.round(rest[i + 1] * 1e6),
      Math.round(rest[i + 2] * 1e6),
    ].join(',');
    if (!vertices.has(key)) vertices.set(key, i / 3);
    ids[i / 3] = vertices.get(key)!;
  }
  return triangles.map((i) => ids[i]);
}

function adjacent(welded: Uint32Array, a: number, b: number) {
  const x = welded[3 * a],
    y = welded[3 * a + 1],
    z = welded[3 * a + 2];
  for (let k = 0; k < 3; k++) {
    const v = welded[3 * b + k];
    if (v === x || v === y || v === z) return true;
  }
  return false;
}

class Face {
  p = [new Vector3(), new Vector3(), new Vector3()];
  edges = [new Vector3(), new Vector3(), new Vector3()];
  normal = new Vector3();
  read(points: Float32Array, triangles: Uint32Array, id: number) {
    for (let i = 0; i < 3; i++) this.p[i].fromArray(points, 3 * triangles[id * 3 + i]);
    for (let i = 0; i < 3; i++) this.edges[i].subVectors(this.p[(i + 1) % 3], this.p[i]);
    this.normal.crossVectors(this.edges[0], this.edges[1]);
    if (!this.normal.lengthSq()) return false;
    this.normal.normalize();
    return true;
  }
}

// Signed translation of a out of b's plane. NaN means the triangle lies
// strictly on one side. A sliver of clearance keeps a touching vertex on
// its own side, even with reversed obstacle winding.
function displacement(a: Face, b: Face) {
  const n = b.normal,
    d = b.p[0].dot(n);
  const x = a.p[0].dot(n) - d,
    y = a.p[1].dot(n) - d,
    z = a.p[2].dot(n) - d;
  const lo = Math.min(x, y, z),
    hi = Math.max(x, y, z);
  if (lo > 1e-10 || hi < -1e-10) return NaN;
  return x + y + z >= 0 ? Math.max(1e-5, -lo) : -Math.max(1e-5, hi);
}

function separated(axis: Vector3, a: Face, b: Face) {
  const x = axis.dot(a.p[0]),
    y = axis.dot(a.p[1]),
    z = axis.dot(a.p[2]);
  const u = axis.dot(b.p[0]),
    v = axis.dot(b.p[1]),
    w = axis.dot(b.p[2]);
  return Math.max(x, y, z) < Math.min(u, v, w) || Math.max(u, v, w) < Math.min(x, y, z);
}

// Exact surface intersection via the separating axis theorem. Coplanar
// triangles also need the in-plane axes perpendicular to each edge.
function intersect(
  a: Face,
  b: Face,
  axis: Vector3,
  i: number,
  j: number,
  external: boolean,
): TriangleContact | null {
  const out = displacement(a, b);
  if (Number.isNaN(out)) return null;
  const back = displacement(b, a);
  if (Number.isNaN(back)) return null;
  if (Math.abs(a.normal.dot(b.normal)) > 1 - 1e-12) {
    for (let k = 0; k < 3; k++) {
      if (
        separated(axis.crossVectors(a.normal, a.edges[k]), a, b) ||
        separated(axis.crossVectors(b.normal, b.edges[k]), a, b)
      )
        return null;
    }
  }
  for (let p = 0; p < 3; p++)
    for (let q = 0; q < 3; q++) {
      if (separated(axis.crossVectors(a.edges[p], b.edges[q]), a, b)) return null;
    }
  // A scene collider supplies a consistent support plane. On self contacts
  // either side can move, so prefer the shallower face-normal correction.
  const reverse = !external && Math.abs(back) < Math.abs(out);
  const n = reverse ? a.normal : b.normal,
    delta = reverse ? -back : out;
  const sign = delta < 0 ? -1 : 1;
  return {
    a: i,
    b: j,
    external,
    normal: [n.x * sign, n.y * sign, n.z * sign],
    depth: Math.abs(delta),
  };
}

/** Test a deformed indexed mesh against itself and/or a fixed scene mesh.
 * All positions must be in the same coordinate system. Bounds and narrow
 * phase scratch space persist across animation samples. By default, embedded
 * details (eyes, teeth, accessories) intersecting at rest do not repel. */
export function createTriangleContacts(
  rest: Float32Array,
  triangles: Uint32Array,
  collider?: Mesh,
  ignoreRest = true,
) {
  const original = rest.slice();
  const body = hierarchy({ positions: original, triangles });
  const scene = collider && hierarchy(collider);
  if (scene && collider) scene.refit(collider.positions);
  let welded: Uint32Array | undefined;
  const a = new Face(),
    b = new Face(),
    axis = new Vector3();
  const stackA = new Uint32Array(96),
    stackB = new Uint32Array(96);

  function collect(
    points: Float32Array,
    other: Hierarchy,
    otherPoints: Float32Array,
    hits: TriangleContact[],
  ) {
    if (!body.n || !other.n) return;
    const external = other !== body;
    const x = body.box,
      y = other.box;
    let size = 1;
    stackA[0] = stackB[0] = 1;
    while (size && hits.length < 512) {
      const i = stackA[--size],
        j = stackB[size];
      if (!external && i === j) {
        if (i >= body.n) continue;
        // Only one of the two mirrored child pairings is needed.
        stackA[size] = 2 * i;
        stackB[size++] = 2 * i;
        stackA[size] = 2 * i + 1;
        stackB[size++] = 2 * i + 1;
        stackA[size] = 2 * i;
        stackB[size++] = 2 * i + 1;
        continue;
      }
      const u = 6 * i,
        v = 6 * j;
      if (
        x[u] > y[v + 3] ||
        y[v] > x[u + 3] ||
        x[u + 1] > y[v + 4] ||
        y[v + 1] > x[u + 4] ||
        x[u + 2] > y[v + 5] ||
        y[v + 2] > x[u + 5]
      )
        continue;
      if (i < body.n && (j >= other.n || i * other.n <= j * body.n)) {
        stackA[size] = 2 * i;
        stackB[size++] = j;
        stackA[size] = 2 * i + 1;
        stackB[size++] = j;
      } else if (j < other.n) {
        stackA[size] = i;
        stackB[size++] = 2 * j;
        stackA[size] = i;
        stackB[size++] = 2 * j + 1;
      } else {
        const p = body.order[i - body.n],
          q = other.order[j - other.n];
        if (!external && adjacent(welded!, p, q)) continue;
        if (!a.read(points, triangles, p) || !b.read(otherPoints, other.triangles, q)) continue;
        const contact = intersect(a, b, axis, p, q, external);
        if (!contact) continue;
        // Check only current hits in the original pose. A dense rest mesh
        // may have many more embedded pairs than the output limit.
        if (
          !external &&
          ignoreRest &&
          a.read(original, triangles, p) &&
          b.read(original, triangles, q) &&
          intersect(a, b, axis, p, q, false)
        )
          continue;
        hits.push(contact);
      }
    }
  }
  return (points: Float32Array, self: boolean): TriangleContact[] => {
    if (points.length !== original.length) throw Error('Collision mesh vertex count changed.');
    if (!self && !scene) return [];
    body.refit(points);
    const hits: TriangleContact[] = [];
    if (scene && collider) collect(points, scene, collider.positions, hits);
    if (self) {
      welded ??= weld(original, triangles);
      collect(points, body, points, hits);
    }
    return hits;
  };
}

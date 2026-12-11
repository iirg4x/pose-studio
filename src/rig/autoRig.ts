import type { Joint, Vec3 } from './types';
import { voxelize } from './voxelWeights';

type Volume = ReturnType<typeof voxelize>;
type Mode = 'auto' | 'chain' | 'biped' | 'quadruped';
const budget = 40;
const axes = [0, 1, 2] as const;
const distanceSq = (a: Vec3, b: Vec3) =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
function center(g: Volume, id: number): Vec3 {
  const { nx, ny, size, origin } = g;
  return [
    origin[0] + size * ((id % nx) + 0.5),
    origin[1] + size * ((Math.floor(id / nx) % ny) + 0.5),
    origin[2] + size * (Math.floor(id / (nx * ny)) + 0.5),
  ];
}

function bounds(points: Vec3[]) {
  const min: Vec3 = [Infinity, Infinity, Infinity],
    max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const point of points)
    for (const axis of axes) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  const span = max.map((v, i) => v - min[i]) as Vec3;
  return { min, span };
}

/** Follow the centers of occupied cross sections. Empty sections do not create
 * stray bones at the origin, even when the mesh is made of separate parts. */
function chain(points: Vec3[]): Joint[] {
  const { min, span } = bounds(points);
  const axis = span.indexOf(Math.max(...span));
  const slices = Array.from({ length: 8 }, () => ({ sum: [0, 0, 0] as Vec3, count: 0 }));
  for (const p of points) {
    const section = slices[Math.min(7, Math.floor((8 * (p[axis] - min[axis])) / span[axis]))];
    section.count++;
    for (const a of axes) section.sum[a] += p[a];
  }
  return slices
    .filter((s) => s.count)
    .map(({ sum, count }, i) => ({
      name: i ? 'Link ' + i : 'Root',
      parent: i - 1,
      position: sum.map((v) => v / count) as Vec3,
    }));
}

// Nominal landmarks guide a local fit to the volume. Weight coordinates by
// occupied cells rather than vertex frequency, which varies with topology.
function preset(points: Vec3[], mode: 'biped' | 'quadruped'): Joint[] {
  const { min, span } = bounds(points);
  const swap = mode === 'quadruped' && span[0] > span[2];
  const joints: Joint[] = [];
  function add(name: string, parent: number, x: number, y: number, z: number) {
    const f = swap ? [z, y, x] : [x, y, z];
    const expected = min.map((v, i) => v + span[i] * f[i]) as Vec3;
    const radii = span.map((d) => Math.max(d * 0.17, 1e-9));
    const sum: Vec3 = [0, 0, 0];
    let mass = 0;
    for (const point of points) {
      const r =
        ((point[0] - expected[0]) / radii[0]) ** 2 +
        ((point[1] - expected[1]) / radii[1]) ** 2 +
        ((point[2] - expected[2]) / radii[2]) ** 2;
      if (r >= 1) continue;
      const w = (1 - r) ** 2;
      mass += w;
      for (const i of axes) sum[i] += point[i] * w;
    }
    let position = mass
      ? (sum.map((v, i) => (0.8 * v) / mass + 0.2 * expected[i]) as Vec3)
      : expected;
    if (parent >= 0 && distanceSq(position, joints[parent].position) < 1e-10) {
      position = expected;
      if (distanceSq(position, joints[parent].position) < 1e-10) return parent;
    }
    return joints.push({ name, parent, position }) - 1;
  }
  if (mode === 'biped') {
    const root = add('Hips', -1, 0.5, 0.51, 0.5);
    const spine = add('Spine', root, 0.5, 0.63, 0.5);
    const chest = add('Chest', spine, 0.5, 0.76, 0.5);
    const neck = add('Neck', chest, 0.5, 0.86, 0.5);
    add('Head', neck, 0.5, 0.96, 0.5);
    for (const sign of [-1, 1]) {
      const side = sign < 0 ? 'Right ' : 'Left ';
      const hip = add(side + 'hip', root, 0.5 + sign * 0.078, 0.48, 0.5);
      const knee = add(side + 'knee', hip, 0.5 + sign * 0.085, 0.265, 0.56);
      const heel = add(side + 'ankle', knee, 0.5 + sign * 0.085, 0.06, 0.46);
      add(side + 'toe', heel, 0.5 + sign * 0.085, 0.04, 0.83);
      const arm = add(side + 'shoulder', chest, 0.5 + sign * 0.12, 0.79, 0.5);
      const elbow = add(side + 'elbow', arm, 0.5 + sign * 0.29, 0.77, 0.46);
      const wrist = add(side + 'wrist', elbow, 0.5 + sign * 0.415, 0.76, 0.5);
      add(side + 'hand', wrist, 0.5 + sign * 0.48, 0.76, 0.5);
    }
  } else {
    const root = add('Pelvis', -1, 0.5, 0.58, 0.27);
    const back = add('Spine', root, 0.5, 0.6, 0.48);
    const chest = add('Chest', back, 0.5, 0.62, 0.7);
    const neck = add('Neck', chest, 0.5, 0.78, 0.79);
    const head = add('Head', neck, 0.5, 0.89, 0.88);
    add('Muzzle', head, 0.5, 0.81, 0.97);
    const tail = add('Tail', root, 0.5, 0.61, 0.15);
    add('Tail end', tail, 0.5, 0.53, 0.04);
    for (const front of [false, true])
      for (const left of [false, true]) {
        const side = (front ? 'Front ' : 'Rear ') + (left ? 'left ' : 'right ');
        const x = left ? 0.73 : 0.27,
          z = front ? 0.7 : 0.27;
        const hip = add(side + 'upper', front ? chest : root, x, 0.51, z);
        const knee = add(side + 'knee', hip, x, 0.32, z + (front ? -0.04 : 0.05));
        const ankle = add(side + 'ankle', knee, x, 0.09, z - 0.02);
        add(side + 'paw', ankle, x, 0.035, z + 0.045);
      }
  }
  return joints;
}

// Work on a coarser grid than the skin solver. The guaranteed empty voxel
// border means no occupied cell can wrap when visiting its neighbors.
function automatic(g: Volume): Joint[] {
  const { nx, ny, cells, size } = g,
    plane = nx * ny;
  const steps: number[] = [];
  for (let z = -1; z <= 1; z++)
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++) {
        if (x || y || z) steps.push(x + y * nx + z * plane);
      }
  const depth = new Uint8Array(cells.length);
  const queue = new Uint32Array(cells.length);
  const faces = [1, -1, nx, -nx, plane, -plane];
  let start = 0,
    end = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] && faces.some((d) => !cells[i + d])) {
      depth[i] = 1;
      queue[end++] = i;
    }
  }
  while (start < end) {
    const i = queue[start++];
    for (const d of faces) {
      const j = i + d;
      if (cells[j] && !depth[j]) {
        queue[end++] = j;
        depth[j] = depth[i] + 1;
      }
    }
  }
  const components: number[][] = [];
  const seen = new Uint8Array(cells.length);
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i] || seen[i]) continue;
    const part = [i];
    seen[i] = 1;
    for (let index = 0; index < part.length; index++)
      for (const d of steps) {
        const j = part[index] + d;
        if (cells[j] && !seen[j]) {
          part.push(j);
          seen[j] = 1;
        }
      }
    components.push(part);
  }
  components.sort((a, b) => b.length - a.length);
  const distance = new Int32Array(cells.length),
    previous = new Int32Array(cells.length),
    seed = new Int32Array(cells.length);
  const merit = new Float64Array(cells.length);
  const joints: Joint[] = [];
  const owner = new Int16Array(cells.length).fill(-1);
  for (const part of components.slice(0, 8)) {
    if (joints.length >= budget || part.length < components[0].length * 0.002) break;
    // Thick, central regions make more stable roots than surface extrema.
    const mean: Vec3 = [0, 0, 0];
    for (const i of part) {
      const point = center(g, i);
      for (const a of axes) mean[a] += point[a] / part.length;
    }
    let root = part[0],
      best = -Infinity;
    for (const i of part) {
      const score = depth[i] - (0.32 * Math.sqrt(distanceSq(mean, center(g, i)))) / size;
      if (score > best) {
        best = score;
        root = i;
      }
    }
    const origin = center(g, root);
    let parent = -1;
    for (let i = 0; i < joints.length; i++) {
      if (
        parent === -1 ||
        distanceSq(origin, joints[i].position) < distanceSq(origin, joints[parent].position)
      )
        parent = i;
    }
    owner[root] = joints.length;
    joints.push({
      name: parent === -1 ? 'Root' : 'Part ' + joints.length,
      parent,
      position: origin,
    });

    // Grow a geodesic tree. Each pass starts at all previously accepted path
    // samples. Prefer paths through thicker regions when distances tie.
    while (joints.length < budget) {
      start = 0;
      end = 0;
      for (const i of part) {
        if (owner[i] === -1) {
          distance[i] = -1;
          continue;
        }
        distance[i] = 0;
        merit[i] = 0;
        seed[i] = i;
        queue[end++] = i;
      }
      let tip = -1,
        extent = 4.5;
      while (start < end) {
        const i = queue[start++];
        const score = distance[i] + 0.82 * depth[i] - 1.35 * depth[seed[i]];
        if (score > extent || (tip !== -1 && score === extent && merit[i] > merit[tip])) {
          tip = i;
          extent = score;
        }
        for (const d of steps) {
          const j = i + d;
          if (!cells[j] || (distance[j] !== -1 && distance[j] !== distance[i] + 1)) continue;
          const quality = merit[i] + depth[i] - (faces.includes(d) ? 0 : 0.05);
          if (distance[j] !== -1 && quality <= merit[j]) continue;
          if (distance[j] === -1) queue[end++] = j;
          distance[j] = distance[i] + 1;
          previous[j] = i;
          merit[j] = quality;
          seed[j] = seed[i];
        }
      }
      if (tip < 0) break;
      const path: number[] = [];
      let cursor = tip;
      while (owner[cursor] === -1) {
        path.push(cursor);
        cursor = previous[cursor];
      }
      path.reverse();
      const links = Math.min(budget - joints.length, Math.max(1, Math.round(path.length / 6)));
      let from = owner[cursor];
      for (let n = 1; n <= links; n++) {
        const first = Math.round((path.length * (n - 1)) / links);
        const last = Math.round((path.length * n) / links) - 1;
        const to = joints.length;
        joints.push({ name: 'Joint ' + to, parent: from, position: center(g, path[last]) });
        for (let j = first; j <= last; j++)
          owner[path[j]] = j - first < (last - first) / 2 ? from : to;
        from = to;
      }
    }
  }
  return joints;
}

/** Topology-independent suggestions. All positions are in the input mesh's
 * rest space. Parents are emitted first for the pose and skin solvers. */
export function autoRig(positions: Float32Array, triangles: Uint32Array, mode: Mode): Joint[] {
  const volume = voxelize(positions, triangles, 48);
  if (mode === 'auto') {
    const joints = automatic(volume);
    if (joints.length >= 3) return joints;
  }
  const points: Vec3[] = [];
  for (let i = 0; i < volume.cells.length; i++) if (volume.cells[i]) points.push(center(volume, i));
  const { span } = bounds(points);
  if (!points.length || Math.max(...span) <= 0) throw Error('No usable mesh surface found.');
  if (mode === 'auto' || mode === 'chain') return chain(points);
  return preset(points, mode);
}

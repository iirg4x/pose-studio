import { BufferAttribute, BufferGeometry, Color, MeshStandardMaterial } from 'three';
import type { Joint, MeshData, PoseKey, Vec3 } from './types';
import type { WeightPatch } from './weightPaint';

// Cross sections are shared by the surface and armature. The wings sweep
// back and turn up toward the tips, with extra volume at the shoulders.
function section(x: number) {
  const r = Math.abs(x);
  const front = 0.37 - 0.53 * r ** 1.42;
  const back = -0.16 - 0.3 * (1 - r) ** 2.9;
  const y = 0.7 + 0.145 * r ** 3 - 0.025 * Math.sin(Math.PI * x) ** 2;
  return { y, z: (front + back) / 2, chord: (front - back) / 2 };
}

function tail(t: number): Vec3 {
  return [0.085 * Math.sin(t * Math.PI) ** 2, 0.695 - 0.046 * Math.sin(t * 4), -0.32 - 0.8 * t];
}

function armature(): Joint[] {
  const joints: Joint[] = [
    { name: 'Body', parent: -1, position: [0, 0.7, 0] },
    { name: 'Head', parent: 0, position: [0, 0.7, 0.32] },
  ];
  const fin = [
    [0.21, 'shoulder'],
    [0.47, 'fin'],
    [0.72, 'outer fin'],
    [0.97, 'tip'],
  ] as const;
  for (const side of [-1, 1]) {
    let parent = 0;
    for (const [x, label] of fin) {
      const { y, z } = section(x);
      const name = (side < 0 ? 'Right ' : 'Left ') + label;
      joints.push({ name, parent, position: [side * x, y, z] });
      parent = joints.length - 1;
    }
  }
  for (let i = 0; i <= 3; i++) {
    joints.push({
      name: 'Tail ' + (i + 1),
      parent: i ? joints.length - 1 : 0,
      position: tail(i / 3),
    });
  }
  return joints;
}

type Surface = (t: number, cos: number, sin: number) => [...Vec3, Color];

/** Procedural practice asset. Every surface joins its last ring sample back
 * to its first, with a single vertex at each pole for watertight voxelization. */
export function demoMesh(): MeshData {
  const vertices: number[] = [],
    colors: number[] = [],
    faces: number[] = [];
  function sweep(rows: number, sides: number, sample: Surface) {
    let previous = 0;
    for (let i = 0; i <= rows; i++) {
      const base = vertices.length / 3;
      const pole = i === 0 || i === rows;
      for (let j = 0; j < sides; j++) {
        const angle = (j * Math.PI * 2) / sides;
        if (j === 0 || !pole) {
          const [x, y, z, color] = sample(i / rows, pole ? 0 : Math.cos(angle), Math.sin(angle));
          vertices.push(x, y, z);
          colors.push(color.r, color.g, color.b);
        }
        const next = (j + 1) % sides;
        if (i === 1) faces.push(previous, base + j, base + next);
        else if (i === rows) faces.push(previous + j, base, previous + next);
        else if (i > 1) {
          faces.push(
            previous + j,
            base + j,
            base + next,
            previous + j,
            base + next,
            previous + next,
          );
        }
      }
      previous = base;
    }
  }

  const deep = new Color(0x0b3159),
    ocean = new Color(0x109caa),
    foam = new Color(0xc0faf2);
  const ink = new Color(0x041329),
    gold = new Color(0xeeb862);
  const paint = new Color();
  sweep(192, 96, (t, c, s) => {
    const x = 2 * t - 1,
      r = Math.abs(x);
    const { y, z, chord } = section(x);
    const thickness = (0.022 + 0.11 * Math.exp(-15 * x * x)) * (1 - x * x) ** 0.75;
    paint.copy(deep).lerp(ocean, 0.13 + 0.64 * r + 0.19 * c);
    paint.lerp(foam, Math.min(0.85, Math.max(0, -2.5 * s)));
    if (s > 0) {
      // Two staggered trails of pale spots follow the swept leading edge.
      for (const row of [0, 1]) {
        const offset = (r - 0.23) * 14 - row * 0.45;
        const spot = Math.round(offset);
        if (spot < 0 || spot > 8 - row) continue;
        const dx = (offset - spot) * 3.6;
        const dz = (c - 0.62 + row * 0.33 - 0.055 * Math.sin(spot * 2)) * (9 - 4 * r);
        paint.lerp(foam, Math.max(0, 1 - dx * dx - dz * dz) * (0.82 - row * 0.36));
      }
    }
    if (r < 0.11 && c > 0.995) paint.copy(ink);
    return [x, y + s * thickness, z + chord * c, paint];
  });

  sweep(48, 16, (t, c, s) => {
    const [x, y, z] = tail(1 - t);
    const radius = 0.006 + 0.035 * t ** 3;
    return [x - c * radius, y + s * radius, z, paint.copy(deep).lerp(ocean, 1 - t)];
  });
  for (const side of [-1, 1]) {
    // Rolled cephalic fins and inset eyes.
    sweep(28, 24, (t, c, s) => {
      const radius = 0.058 * (1 - t) ** 0.58;
      const x = side * (0.115 + 0.037 * Math.sin(t * Math.PI));
      const y = 0.7 + 0.049 * t ** 3;
      paint
        .copy(deep)
        .lerp(ocean, t)
        .lerp(foam, Math.max(0, side * c) ** 2);
      return [x - radius * c, y + radius * s, 0.245 + 0.265 * t, paint];
    });
    sweep(20, 24, (t, c, s) => {
      const radius = 0.028 * Math.sin(Math.PI * t);
      const color = t > 0.6 && t < 0.73 ? gold : s > 0.65 && c > 0.25 && t > 0.83 ? foam : ink;
      return [
        side * 0.15 - radius * c,
        0.754 + radius * s,
        0.278 - 0.03 * Math.cos(Math.PI * t),
        color,
      ];
    });
  }
  const positions = new Float32Array(vertices),
    triangles = new Uint32Array(faces);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.setIndex(new BufferAttribute(triangles, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.47 });
  return {
    name: 'Manta',
    geometry,
    materials: [material],
    positions,
    triangles,
    joints: armature(),
  };
}

/** Keep the inset eyes and rolled fins moving with the skull. At the tail
 * attachment, bind both surfaces to the first tail segment. These are ordinary
 * editable paint strokes for a new example, separate from its voxel binding. */
export function demoPaint(mesh: MeshData): WeightPatch[] {
  const tailRoot = mesh.joints?.findIndex(({ name }) => name === 'Tail 1') ?? -1;
  const patches: WeightPatch[] = [];
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.abs(p[i]),
      z = p[i + 2];
    if (x < 0.21 && z > 0.21) patches.push([i / 3, 0, 0, 0, 0, 1, 0, 0, 0]);
    if (tailRoot >= 0 && x < 0.07 && z < -0.36 && z > -0.5)
      patches.push([i / 3, tailRoot, 0, 0, 0, 1, 0, 0, 0]);
  }
  return patches;
}

/** The stroke travels outwards, with a delayed sideways wave in the tail.
 * Rotate the rest offsets so every authored pose preserves bone length. */
export function demoKeys(joints: Joint[]): PoseKey[] {
  return [0, 12, 36, 60, 72].map((frame) => {
    const phase = ((frame % 72) * Math.PI) / 36;
    const positions: Vec3[] = [];
    for (const {
      position: [x, y, z],
      parent,
    } of joints) {
      if (parent < 0) {
        positions.push([x, y - 0.052 * Math.sin(phase), z]);
        continue;
      }
      const [px, py, pz] = joints[parent].position;
      const [a, b, c] = positions[parent];
      let u = x - px,
        v = y - py,
        w = z - pz;
      if (parent !== 0) {
        const fin = Math.abs(x) > 0.15;
        const angle = fin
          ? Math.sign(x) * (0.18 + 0.44 * Math.abs(x)) * Math.sin(phase + 1.8 - 1.9 * Math.abs(x))
          : 0.23 * Math.sin(phase + 3 * z);
        const cos = Math.cos(angle),
          sin = Math.sin(angle);
        if (fin) [u, v] = [u * cos - v * sin, u * sin + v * cos];
        else [u, w] = [u * cos - w * sin, u * sin + w * cos];
      }
      positions.push([a + u, b + v, c + w]);
    }
    return { frame, positions };
  });
}

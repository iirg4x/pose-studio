import { BoxGeometry } from 'three';
import { solveContacts } from '../src/rig/meshContacts';
import { expect, it } from 'vitest';
import { freshRig } from '../src/rig/edits';
import { demoKeys, demoMesh, demoPaint } from '../src/rig/manta';
import { simulate } from '../src/rig/physics';
import { refineWeights } from '../src/rig/refineWeights';
import { createDeformer } from '../src/rig/surfaceContacts';
import { createTriangleContacts } from '../src/rig/triangleContacts';
import { voxelWeights } from '../src/rig/voxelWeights';
import { applyPaint } from '../src/rig/weightPaint';

it('keeps Manta attachments together while the wings and tail move independently', () => {
  const mesh = demoMesh();
  const { positions, triangles } = mesh;
  const joints = mesh.joints!;
  const { keys, pins, end, settings, resolution } = freshRig(joints, demoKeys(joints));
  const base = voxelWeights(positions, triangles, joints, resolution);
  const refined = refineWeights(positions, triangles, joints, base);
  const skin = createDeformer(joints, positions, applyPaint(refined, demoPaint(mesh)));
  const detect = createTriangleContacts(positions, triangles);
  const frames = simulate(joints, keys, pins, end, settings);
  let wing = 0,
    tail = 0;
  for (const f of [0, 12, 24, 36, 60]) {
    const points = skin(frames[f]);
    expect(detect(points, true)).toEqual([]);
    const rise = frames[f][0][1] - joints[0].position[1];
    for (let i = 0; i < positions.length; i += 3) {
      if (positions[i] > 0.95)
        wing = Math.max(wing, Math.abs(points[i + 1] - positions[i + 1] - rise));
      if (positions[i + 2] < -1) tail = Math.max(tail, Math.abs(points[i] - positions[i]));
    }
  }
  expect(wing).toBeGreaterThan(0.2);
  expect(tail).toBeGreaterThan(0.05);
});

it('separates a fin from a solid obstacle without dragging the anchored body', () => {
  const mesh = demoMesh();
  const { positions, triangles } = mesh,
    joints = mesh.joints!;
  const { keys, pins, end, settings, resolution } = freshRig(joints, demoKeys(joints));
  const binding = applyPaint(
    refineWeights(
      positions,
      triangles,
      joints,
      voxelWeights(positions, triangles, joints, resolution),
    ),
    demoPaint(mesh),
  );
  const frames = simulate(joints, keys, pins, end, settings).filter((_, f) => f % 12 === 0);
  const box = new BoxGeometry(0.56, 0.112, 0.112).translate(0.82, 0.676, 0);
  const obstacle = {
    positions: new Float32Array(box.attributes.position.array),
    triangles: new Uint32Array(box.index!.array),
  };
  const result = solveContacts(
    joints,
    frames,
    pins,
    0,
    binding,
    positions,
    triangles,
    true,
    obstacle,
  );
  expect(result.corrected).toBeGreaterThan(0);
  expect(result.unresolved).toBe(0);
  const skin = createDeformer(joints, positions, binding);
  const detect = createTriangleContacts(positions, triangles, obstacle);
  result.frames.forEach((pose, f) => {
    expect(pose[0]).toEqual(frames[f][0]);
    expect(detect(skin(pose), true)).toHaveLength(0);
  });
});

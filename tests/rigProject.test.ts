import { describe, expect, it } from 'vitest';
import { loadRig, saveRig } from '../src/rig/rigProject';
import type { RigDocument } from '../src/rig/rigProject';

function document(): RigDocument {
  return {
    joints: [
      { name: 'Body', parent: -1, position: [0, 1, 0] },
      { name: '尾びれ', parent: 0, position: [0, 1, -1] },
    ],
    keys: [
      {
        frame: 0,
        positions: [
          [0, 1, 0],
          [0, 1, -1],
        ],
      },
      {
        frame: 600,
        positions: [
          [0, 2, 0],
          [0, 2, -1],
        ],
      },
    ],
    pins: [1],
    settings: { fps: 24, gravity: 9.81, ground: -2, stiffness: 0.75, strength: 1, damping: 0 },
    end: 600,
    resolution: 64,
  };
}

function project(...parts: BlobPart[]) {
  return new File(parts, 'animation.poserig');
}

// Build an independent input so that the reader is tested even when the
// writer correctly refuses to serialize a malformed document.
function external(doc: unknown, source: unknown = null, extensions?: object) {
  const json = new TextEncoder().encode(JSON.stringify({ doc, source, ...extensions }));
  const size = new ArrayBuffer(4);
  new DataView(size).setUint32(0, json.length, true);
  return project('POSERIG', new Uint8Array([extensions ? 2 : 1]), size, json);
}

describe('portable rig project', () => {
  it('round-trips demo data without a model and snapshots the document on save', async () => {
    const original = document();
    const saved = saveRig(original, null);
    original.joints[1].position[2] = 3;
    expect(await loadRig(project(saved))).toEqual({ doc: document(), source: null });
  });
  it('appends the exact model bytes after UTF-8 metadata and preserves file details', async () => {
    const data = new Uint8Array([0, 255, 128, 0, 9, 13, 10, 15]);
    const model = new File([data], '魟魚.GLB', {
      type: 'model/gltf-binary',
      lastModified: 123456789,
    });
    const saved = saveRig(document(), model);
    expect(new Uint8Array(await saved.slice(-data.length).arrayBuffer())).toEqual(data);
    const { doc, source } = await loadRig(project(saved));
    expect(doc).toEqual(document());
    expect(source?.name).toBe(model.name);
    expect(source?.type).toBe(model.type);
    expect(source?.lastModified).toBe(model.lastModified);
    expect(new Uint8Array(await source!.arrayBuffer())).toEqual(data);
  });
  it('allows unkeyed rigs at the joint limit and each supported resolution', async () => {
    const doc = document();
    doc.keys = [];
    doc.end = 1;
    for (let i = 2; i < 128; i++)
      doc.joints.push({ name: String(i), parent: i - 1, position: [0, 1, -i] });
    for (const resolution of [32, 64, 96, 128]) {
      doc.resolution = resolution;
      expect((await loadRig(project(saveRig(doc, null)))).doc).toEqual(doc);
    }
  });
  const invalid: [string, (doc: RigDocument) => void][] = [
    ['second root', (d) => (d.joints[1].parent = -1)],
    ['self reference', (d) => (d.joints[1].parent = 1)],
    ['missing root', (d) => (d.joints[0].parent = 0)],
    ['overlapping rest joints', (d) => (d.joints[1].position = [0, 1, 0])],
    ['invalid joint position', (d) => (d.joints[0].position[1] = NaN)],
    ['excess joints', (d) => (d.joints.length = 129)],
    ['invalid key position', (d) => (d.keys[0].positions[0][0] = Infinity)],
    ['missing pose', (d) => d.keys[1].positions.pop()],
    ['duplicate key', (d) => (d.keys[1].frame = 0)],
    ['unsorted keys', (d) => d.keys.reverse()],
    ['fractional key', (d) => (d.keys[0].frame = 0.5)],
    ['key after end', (d) => (d.keys[1].frame = 601)],
    ['negative key', (d) => (d.keys[0].frame = -1)],
    ['duplicate pin', (d) => d.pins.push(1)],
    ['invalid pin', (d) => d.pins.push(2)],
    ['unsupported resolution', (d) => (d.resolution = 48)],
    ['end frame zero', (d) => (d.end = 0)],
    ['excess end frame', (d) => (d.end = 601)],
    ['fps', (d) => (d.settings.fps = 11)],
    ['gravity', (d) => (d.settings.gravity = 31)],
    ['ground', (d) => (d.settings.ground = -2.01)],
    ['stiffness', (d) => (d.settings.stiffness = 1.1)],
    ['strength', (d) => (d.settings.strength = -0.3)],
    ['damping', (d) => (d.settings.damping = 1.1)],
    ['learning weight', (d) => (d.learning = 1.01)],
    ['invalid refinement mode', (d) => Object.assign(d, { refine: 1 })],
    ['invalid contacts', (d) => Object.assign(d, { contacts: 'all' })],
  ];
  it.each(invalid)('rejects %s on both save and load', async (_, modify) => {
    const doc = document();
    modify(doc);
    expect(() => saveRig(doc, null)).toThrow();
    await expect(loadRig(external(doc))).rejects.toThrow();
  });
  it('checks framing, version, metadata length and JSON before use', async () => {
    const valid = saveRig(document(), null);
    await expect(loadRig(project('bad'))).rejects.toThrow(/poserig/);
    await expect(loadRig(project('POSERIG', new Uint8Array([3]), valid.slice(8)))).rejects.toThrow(
      /version/,
    );
    await expect(loadRig(project(valid.slice(0, -1)))).rejects.toThrow(/size/);
    await expect(
      loadRig(project(valid.slice(0, 8), new Uint8Array([1, 0, 0, 0]), '{')),
    ).rejects.toThrow(/metadata/);
    await expect(loadRig(project(valid, 'extra'))).rejects.toThrow(/size/);
  });
  it('rejects unsupported model names and truncated models', async () => {
    const source = new File(['v 0 0 0'], 'model.obj');
    const saved = saveRig(document(), source);
    await expect(loadRig(project(saved.slice(0, -1)))).rejects.toThrow(/size/);
    expect(() => saveRig(document(), new File(['data'], 'model.zip'))).toThrow(/model/);
    await expect(
      loadRig(external(document(), { name: '../name.obj', type: '', size: 1, lastModified: 0 })),
    ).rejects.toThrow(/model/);
  });
});

function extended(): RigDocument {
  return {
    ...document(),
    learning: 0.5,
    refine: true,
    contacts: 'mesh',
    paint: [
      [24, 1, 0, 0, 0, 0.75, 0.25, 0, 0],
      [2999999, 0, 1, 0, 0, 1, 0, 0, 0],
    ],
    obstacle: {
      name: 'Ground',
      offset: [1, 2, -3],
      scale: 0.01,
      positions: new Float32Array([99, -1, 1, 2, 0, 1, 0, 1, 0, 3, 99]).subarray(1, 10),
      triangles: new Uint32Array([99, 0, 2, 1, 99]).subarray(1, 4),
    },
  };
}

describe('portable painted rigs and collision meshes', () => {
  it('opens independent v1 files and keeps unextended saves portable', async () => {
    const doc = document();
    expect(await loadRig(external(doc))).toEqual({ doc, source: null });
    const saved = saveRig(doc, null);
    expect(new Uint8Array(await saved.slice(7, 8).arrayBuffer())[0]).toBe(1);
  });
  it('round trips all v2 sections in front of the exact source bytes', async () => {
    const original = extended();
    const model = new File([new Uint8Array([255, 0, 44, 57])], 'robot.glb', { lastModified: 1234 });
    const saved = saveRig(original, model);
    original.paint![0][5] = 0;
    original.obstacle!.positions[0] = 100;
    const bytes = await saved.arrayBuffer();
    const view = new DataView(bytes);
    expect(view.getUint8(7)).toBe(2);
    const offset = 12 + view.getUint32(8, true);
    expect(bytes.byteLength).toBe(offset + 2 * 24 + 9 * 4 + 3 * 4 + model.size);
    expect(view.getUint32(offset, true)).toBe(24);
    expect(view.getFloat32(offset + 8, true)).toBe(0.75);
    expect(view.getFloat32(offset + 2 * 24, true)).toBe(-1);
    const restored = await loadRig(project(saved));
    expect(restored.doc).toEqual(extended());
    expect(restored.source?.name).toBe(model.name);
    expect(restored.source?.lastModified).toBe(model.lastModified);
    expect(await restored.source!.arrayBuffer()).toEqual(await model.arrayBuffer());
  });
  it('retains explicit off settings, empty patches, and independent optional sections', async () => {
    for (const options of [
      { contacts: 'joints' as const, learning: 0, refine: false },
      { contacts: 'floor' as const, learning: 1, paint: [] },
      { obstacle: { ...extended().obstacle!, scale: 10 } },
      { paint: extended().paint },
    ]) {
      const doc = { ...document(), ...options };
      expect(await loadRig(project(saveRig(doc, null)))).toEqual({ doc, source: null });
    }
  });
  const invalid: [string, (doc: RigDocument) => void][] = [
    ['duplicate painted vertices', (d) => (d.paint![1][0] = 24)],
    ['negative vertex', (d) => (d.paint![0][0] = -1)],
    ['out of range vertex', (d) => (d.paint![0][0] = 3000000)],
    ['noninteger joint', (d) => (d.paint![0][2] = 0.1)],
    ['out of range joint', (d) => (d.paint![0][2] = 2)],
    ['negative weight', (d) => (d.paint![0][7] = -0.2)],
    ['nonfinite weight', (d) => (d.paint![0][6] = NaN)],
    ['unnormalized row', (d) => (d.paint![0][5] = 0.4)],
    ['incomplete paint', (d) => d.paint![0].pop()],
    ['missing name', (d) => (d.obstacle!.name = '')],
    ['invalid coordinate', (d) => (d.obstacle!.positions[1] = Infinity)],
    [
      'transformed coordinate overflow',
      (d) => {
        d.obstacle!.scale = 10;
        d.obstacle!.positions[0] = 1e38;
      },
    ],
    ['invalid offset', (d) => (d.obstacle!.offset[1] = NaN)],
    ['scale under minimum', (d) => (d.obstacle!.scale = 0.001)],
    ['scale over maximum', (d) => (d.obstacle!.scale = 11)],
    ['missing vertex', (d) => (d.obstacle!.triangles[0] = 3)],
    ['incomplete face', (d) => (d.obstacle!.triangles = new Uint32Array(4))],
  ];
  it.each(invalid)('refuses to write %s', (_, alter) => {
    const doc = extended();
    alter(doc);
    expect(() => saveRig(doc, null)).toThrow();
  });

  it('rejects oversized or inconsistent section lengths before allocation', async () => {
    const obstacle = { name: 'Fence', vertices: 3, indices: 3, offset: [0, 0, 0], scale: 1 };
    for (const extras of [
      { paintRows: 3000001 },
      { paintRows: -1 },
      { paintRows: 0.4 },
      { obstacle: { ...obstacle, vertices: 3000001 } },
      { obstacle: { ...obstacle, indices: 12000003 } },
      { obstacle: { ...obstacle, indices: 4 } },
      { obstacle: { ...obstacle, scale: 0 } },
      { obstacle },
    ])
      await expect(loadRig(external(document(), null, extras))).rejects.toThrow();
    const saved = saveRig(extended(), null);
    await expect(loadRig(project(saved.slice(0, -1)))).rejects.toThrow(/size/);
    await expect(loadRig(project(saved, 'extra'))).rejects.toThrow(/size/);
    await expect(loadRig(project('POSERIG', new Uint8Array([1]), saved.slice(8)))).rejects.toThrow(
      /version/,
    );
  });

  it('checks binary paint and obstacles even when the metadata is valid', async () => {
    const saved = saveRig(extended(), null);
    const corrupt: ((data: DataView) => void)[] = [
      (d) => d.setUint32(0, 3000000, true),
      (d) => d.setUint8(4, 2),
      (d) => d.setFloat32(8, NaN, true),
      (d) => d.setFloat32(12, -0.5, true),
      (d) => d.setFloat32(16, 0.1, true),
      (d) => d.setUint32(24, 24, true),
      (d) => d.setFloat32(48, Infinity, true),
      (d) => d.setUint32(48 + 36, 3, true),
    ];
    for (const damage of corrupt) {
      const b = await saved.arrayBuffer();
      damage(new DataView(b, 12 + new DataView(b).getUint32(8, true)));
      await expect(loadRig(project(b))).rejects.toThrow();
    }
  });
});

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
function external(doc: unknown, source: unknown = null) {
  const json = new TextEncoder().encode(JSON.stringify({ doc, source }));
  const size = new ArrayBuffer(4);
  new DataView(size).setUint32(0, json.length, true);
  return project('POSERIG', new Uint8Array([1]), size, json);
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
    await expect(loadRig(project('POSERIG', new Uint8Array([2]), valid.slice(8)))).rejects.toThrow(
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

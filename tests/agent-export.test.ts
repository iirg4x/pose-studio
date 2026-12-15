import { readFile } from 'node:fs/promises';
import { beforeAll, describe, it, expect } from 'vitest';
import { accessor, readGlb } from '../src/core/fbx/gltf';
import { readFbxScene } from '../src/core/fbx/scene';
import { exportMotion } from '../src/agent/exportMotion';
import { loadAgentRig, runJob } from '../src/agent/headless';

let model: Uint8Array;
let source: Uint8Array;
let bad: Uint8Array;
beforeAll(async () => {
  model = new Uint8Array(await readFile('public/assets/manny.glb'));
  const sampler = await loadAgentRig(model.slice().buffer);
  const create = { name: 'Shift on a moving floor', fps: 30, end: 6 };
  const path = {
    op: 'path',
    control: 'root',
    ease: 'linear',
    points: [
      { frame: 0, p: [0, 0, 0] },
      { frame: 6, p: [0.06, 0, 0] },
    ],
  };
  const move = { op: 'rules', physics: { groundVelocity: [0.3, 0, 0] } };
  const output = async (operations: unknown[]) =>
    (await runJob(sampler, { create, operations }, undefined, undefined, true)).output!;
  source = await output([move, path]);
  bad = await output([path]);
});
describe('re-imported animation delivery', () => {
  it('preserves the original skin, embedded data and duration in GLB', async () => {
    const result = await exportMotion(source, model, 'glb');
    expect(result.report).toMatchObject({
      ok: true,
      rateHz: 60,
      bones: 89,
      verification: { samples: 13 },
    });
    const original = readGlb(model),
      file = readGlb(result.output!);
    expect(file.json.skins).toEqual(original.json.skins);
    expect(file.json.meshes).toEqual(original.json.meshes);
    expect(
      Buffer.compare(original.buffers[0], file.buffers[0].subarray(0, original.buffers[0].length)),
    ).toBe(0);
    expect(file.json.animations?.[0].channels).toHaveLength(89 * 3);
  }, 30000);
  it.each([1, 2, 3, 4])(
    'bakes each replay pose without altering the physical clock at %i substeps',
    async (n) => {
      const result = await exportMotion(source, model, 'glb', undefined, n, true, 'replay');
      const count = 12 * n + 1;
      expect(result.report).toMatchObject({
        ok: true,
        samples: count,
        rateHz: 60 * n,
        forces: { sampleHz: 30 * Math.max(2, n), complete: true },
        verification: { samples: count },
      });
      const glb = readGlb(result.output!);
      const a = glb.json.animations![0].samplers[0];
      const input = accessor(glb, a.input);
      expect(input.count).toBe(count);
      for (let i = 0; i < count; i++) expect(input.values[i]).toBeCloseTo(i / (60 * n), 6);
    },
    30000,
  );
  it('round-trips every FBX bone and time through the Unreal animation writer', async () => {
    const result = await exportMotion(source, model, 'fbx', undefined, 3);
    expect(result.report).toMatchObject({ ok: true, rateHz: 90, verification: { samples: 19 } });
    const file = readFbxScene(result.output!);
    expect(file.rigs[0].bones).toHaveLength(89);
    expect(file.rigs[0].actions).toHaveLength(1);
    const action = file.rigs[0].actions[0];
    expect(action.end - action.start).toBeCloseTo(0.2, 6);
  }, 30000);
  it('can withhold an otherwise valid export with no resolvable floor pressure', async () => {
    const sampler = await loadAgentRig(model.slice().buffer);
    const { output } = await runJob(
      sampler,
      {
        create: { name: 'Unloaded feet', fps: 30, end: 4 },
        operations: [
          {
            op: 'rules',
            physics: {
              massKg: 75,
              loads: [{ body: 'pelvis', from: 0, to: 4, forceN: [0, 75 * 9.81, 0] }],
            },
          },
          { op: 'audit' },
        ],
      },
      undefined,
      undefined,
      true,
    );
    const blocked = await exportMotion(output!, model, 'glb', undefined, 2, true);
    expect(blocked.output).toBeUndefined();
    expect(blocked.report).toMatchObject({
      ok: false,
      forces: {
        complete: false,
        gaps: expect.arrayContaining([expect.objectContaining({ reason: 'noPressure' })]),
      },
      reason: expect.stringMatching(/coverage/),
    });
    const passed = await exportMotion(source, model, 'glb', undefined, 2, true);
    expect(passed.report).toMatchObject({
      ok: true,
      forces: { complete: true, gaps: [], sampleHz: 60 },
    });
  }, 30000);
  it('never releases a baked asset for a failed audit or unknown clip', async () => {
    const result = await exportMotion(bad, model, 'fbx');
    expect(result.report).toMatchObject({
      ok: false,
      failures: expect.arrayContaining([expect.objectContaining({ rule: 'footSlide' })]),
    });
    expect(result.output).toBeUndefined();
    await expect(exportMotion(source, model, 'glb', 'unknown')).rejects.toThrow(/Unknown clip/);
    await expect(exportMotion(source, model, 'glb', undefined, 0)).rejects.toThrow(/substeps/);
    await expect(exportMotion(source, model, 'fbx', undefined, 2, true, 'replay')).rejects.toThrow(
      /GLB/,
    );
    const replay = await exportMotion(bad, model, 'glb', undefined, 2, true, 'replay');
    expect(replay.output).toBeUndefined();
    expect(replay.report.ok).toBe(false);
  });
});

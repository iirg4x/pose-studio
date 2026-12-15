import { describe, expect, it } from 'vitest';
import { runRigJob } from '../src/agent/rigJob';
import { freshRig, removeTip } from '../src/rig/edits';
import { saveRig, loadRig } from '../src/rig/rigProject';
import type { Joint, Vec3 } from '../src/rig/types';

function rig() {
  const joints: Joint[] = [
    { name: 'Base', parent: -1, position: [0, 0, 0] },
    { name: 'Left elbow', parent: 0, position: [1, 0, 0] },
    { name: 'Left wrist', parent: 1, position: [2, 0, 0] },
    { name: 'Fin', parent: 0, position: [0, 1, 0] },
    { name: 'Tip', parent: 2, position: [3, 0, 0] },
  ];
  const doc = freshRig(joints, [{ frame: 6, positions: joints.map((j) => j.position) }]);
  doc.paint = [[0, 0, 1, 2, 3, 0.5, 0.5, 0, 0]];
  doc.obstacle = {
    name: 'floor',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
    triangles: new Uint32Array([0, 1, 2]),
    offset: [0, -1, 0],
    scale: 1,
  };
  return doc;
}
const model = new File(['v 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\n'], 'triangle.obj', {
  type: 'text/plain',
  lastModified: 123,
});
async function bytes(doc = rig()) {
  return new Uint8Array(await saveRig(doc, model).arrayBuffer());
}
async function open(output: Uint8Array) {
  return loadRig(new File([new Uint8Array(output)], 'out.poserig'));
}

describe('native positional rigs', () => {
  it('checks every link, repairs a bent chain and an unrelated stretched branch, and preserves the model and binary payloads', async () => {
    const doc = rig(),
      input = await bytes(doc);
    const { report, output } = await runRigJob(
      {
        operations: [
          { op: 'validate', frame: 0 },
          { op: 'rules', bones: { '2': { maxBendDeg: 110 }, '4': { maxSwingDeg: 45 } } },
          { op: 'key', frame: 3, positions: { '2': [0, 0, 0], '3': [0, 2, 0], '4': [-1, 0, 0] } },
          { op: 'validate', frame: 3 },
          { op: 'fix' },
          { op: 'sample' },
        ],
      },
      input,
      true,
    );
    expect(report).toMatchObject({
      format: 'poserig',
      ok: true,
      checked: 'clip',
      end: 6,
      edited: true,
    });
    expect(report.results[0]).toMatchObject({ ok: true, bonesChecked: 4, framesChecked: 1 });
    expect(report.results[3]).toMatchObject({
      ok: false,
      failures: expect.arrayContaining([
        expect.objectContaining({
          bone: 'Left wrist',
          id: 2,
          joint: 'Left elbow',
          jointIndex: 1,
          frame: 3,
          side: 'left',
          measuredDeg: 180,
          rule: 'maxBendDeg',
          limitDeg: 110,
        }),
        expect.objectContaining({
          bone: 'Fin',
          id: 3,
          rule: 'maxLengthChangePct',
          measuredPct: 100,
        }),
      ]),
    });
    expect(report.results[4]).toMatchObject({
      ok: true,
      blocked: [],
      after: { bonesChecked: 4, framesChecked: 7, failures: [] },
    });
    const samples = (
      report.results[5] as { frames: { positions: Vec3[]; bones: { bendDeg: number }[] }[] }
    ).frames;
    expect(samples).toHaveLength(7);
    expect(samples[3].bones[1].bendDeg).toBeCloseTo(110, 4);
    expect(samples[3].bones[3].bendDeg).toBeCloseTo(0, 4);
    const { doc: loaded, source } = await open(output!);
    expect(loaded.joints[2].motionLimit).toEqual({ maxBendDeg: 110 });
    expect(removeTip(loaded, 3).joints[3].motionLimit).toEqual({ maxSwingDeg: 45 });
    expect(loaded.paint).toEqual(doc.paint);
    expect(loaded.obstacle).toEqual(doc.obstacle);
    expect(loaded.settings).toEqual(doc.settings);
    expect(loaded.pins).toEqual(doc.pins);
    expect(source!.name).toEqual(model.name);
    expect(await source!.text()).toBe(await model.text());
    expect((await runRigJob({ operations: [{ op: 'validate' }] }, output!)).report.ok).toBe(true);
    expect((await open(input)).doc).toEqual(doc);
  });

  it('reports a pinned subtree without moving any joint and supports reset and explicit correction', async () => {
    const doc = rig();
    doc.pins.push(4);
    const input = await bytes(doc);
    const first = await runRigJob(
      {
        operations: [
          { op: 'key', frame: 1, positions: { 2: [0, 0, 0], 4: [-1, 0, 0] } },
          { op: 'fix', frame: 1 },
        ],
      },
      input,
      true,
    );
    expect(first.report.ok).toBe(false);
    expect(first.report.results[1]).toMatchObject({
      changes: [],
      blocked: expect.arrayContaining([
        expect.objectContaining({ frame: 1, id: 2, reason: expect.stringMatching(/pinned/) }),
      ]),
    });
    const saved = await open(first.output!);
    expect(saved.doc.keys[0].positions[4]).toEqual([-1, 0, 0]);
    const corrected = await runRigJob(
      {
        operations: [
          { op: 'rules', bones: { 2: { enabled: false } } },
          { op: 'rules', reset: true },
          { op: 'copyPose', from: 0, frame: 1 },
          { op: 'moveKey', frame: 1, to: 2 },
          { op: 'deleteKey', frame: 2 },
          { op: 'reach', frame: 4, joint: 3, p: [0, 1, 0] },
          { op: 'keys' },
          { op: 'read', frame: 4 },
        ],
      },
      first.output!,
      true,
    );
    expect(corrected.report).toMatchObject({ ok: true, checked: 'clip' });
    expect(corrected.report.results[5]).toMatchObject({ errorMeters: 0 });
    expect((await open(corrected.output!)).doc.keys.map((k) => k.frame)).toEqual([4, 6]);
  });

  it('applies a fallback to unnamed links, restores collapsed segments and rejects invalid metadata', async () => {
    const input = await bytes();
    const job = await runRigJob(
      {
        operations: [
          { op: 'key', frame: 2, positions: { 3: [0, -1, 0], 4: [2, 0, 0] } },
          { op: 'fix', frame: 2 },
        ],
      },
      input,
    );
    expect(job.report.results[1]).toMatchObject({
      ok: true,
      before: {
        failures: expect.arrayContaining([
          expect.objectContaining({ id: 3, measuredDeg: 180, rule: 'maxSwingDeg' }),
          expect.objectContaining({ id: 4, measuredDeg: null, rule: 'unmeasurable' }),
        ]),
      },
    });
    for (const operation of [
      { op: 'read', frame: 0.3 },
      { op: 'rules', bones: { 0: { maxSwingDeg: 30 } } },
      { op: 'rules', bones: { 1: { maxBendDeg: 80 } } },
      { op: 'rules', bones: { 2: { maxSwingDeg: -1 } } },
      { op: 'key', frame: 1, positions: { 6: [2, 3, 4] } },
      { op: 'reach', frame: 1, joint: 3, p: [NaN, 0, 0] },
    ]) {
      await expect(runRigJob({ operations: [operation] }, input)).rejects.toThrow(
        /operations\[0\]/,
      );
    }
  });
});

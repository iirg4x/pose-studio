import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { decodeProject, encodeProject } from '../shared/project-codec.mjs';
import { fixMotion, validateMotion } from '../src/agent/validation';
import { runOperations, type Operation } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import { liveAgent } from '../src/agent/live';
import { type Clip, type PoseSampler } from '../src/agent/poseSampler';
import { blankProject } from '../src/core/assets';
import { addAnimationLayer } from '../src/core/layers';
import { entry, library, validateLibrary } from '../src/core/library';
import {
  clone,
  createFirstPersonAction,
  evaluate,
  pose,
  sample,
  validateProject,
} from '../src/core/model';
import { projectSaveSignature } from '../src/core/projectSaving';
import { StudioStore } from '../src/core/store';
import { trackFrames } from '../src/core/timelineKeys';
import { readProjectDocument } from '../src/platform/projectDocuments';
import { assetHash, encode64 } from '../src/platform/portableAssets';

let sampler: PoseSampler;
beforeAll(async () => {
  const bytes = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
});

function fresh(end = 12): Clip {
  const project = blankProject(sampler.rig.restControls);
  project.end = end;
  return { project, frame: 0, drafts: {} };
}
function batch(clip: Clip, ...operations: Operation[]) {
  return runOperations(clip, sampler, operations);
}

describe('solved bend checks on manny.glb', () => {
  it('agrees with independent bone geometry and ignores root motion, wrist rotation and forearm twist', () => {
    const clip = fresh();
    const valid = validateMotion(sampler, clip, 0);
    expect(valid).toMatchObject({ ok: true, framesChecked: 1, failures: [] });
    const angle = sampler.measure(clip.project, 0, 'elbow_l').measuredDeg!;
    const [a, b, c] = ['upperarm_l', 'lowerarm_l', 'hand_l'].map((n) => sampler.rig.position(n));
    expect(angle).toBeCloseTo(180 - (a.sub(b).angleTo(c.clone().sub(b)) * 180) / Math.PI, 5);
    const axis = sampler.rig.bones.get('hand_l')!.position.clone().normalize();
    const q = new Quaternion().setFromAxisAngle(axis, 2.8).toArray();
    const result = batch(
      clip,
      {
        op: 'key',
        frame: 2,
        controls: {
          root: { p: [1, 0, -2], rotationDeg: [8, 78, 3] },
          forearm_l: { q },
          wrist_l: { rotationDeg: [150, 2, 0] },
        },
      },
      { op: 'read', frame: 2, controls: ['forearm_l'], bones: ['hand_l'] },
    );
    sampler.solve({ ...clip, project: result.project }, 2);
    expect(sampler.measure(result.project, 2, 'elbow_l').measuredDeg).toBeCloseTo(angle, 3);
    expect(result.results[1]).toMatchObject({
      op: 'read',
      bones: { hand_l: { p: expect.any(Array) } },
    });
  });

  it('reports actionable failures on both sides, disabled rules, inclusive boundaries and minimums', () => {
    const clip = fresh();
    const applied = batch(
      clip,
      {
        op: 'rules',
        set: { elbow_r: { enabled: false }, knee_l: { minDeg: 35 }, knee_r: { maxDeg: 120 } },
      },
      { op: 'key', frame: 4, bends: { elbow_l: 150, elbow_r: 172, knee_l: 12, knee_r: 165 } },
      { op: 'validate', frame: 4 },
    );
    const draft = { ...clip, project: applied.project };
    const { failures } = validateMotion(sampler, draft, 4);
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatchObject({
      id: 'knee_l',
      joint: 'knee',
      side: 'left',
      frame: 4,
      mode: 'fk',
      control: 'shin_l',
      rule: 'minBend',
      limitDeg: 35,
    });
    expect(failures[0].measuredDeg).toBeCloseTo(12, 3);
    expect(failures[1]).toMatchObject({
      joint: 'knee',
      side: 'right',
      frame: 4,
      rule: 'maxBend',
      limitDeg: 120,
    });
    expect(failures[1].excessDeg).toBeCloseTo(45, 3);
    expect(applied.ok).toBe(false);
    const repaired = batch(draft, { op: 'fix', frame: 4 });
    expect(repaired.ok).toBe(true);
    expect(repaired.project.tracks.forearm_r).toEqual(applied.project.tracks.forearm_r);
    expect(
      batch(
        { ...draft, project: repaired.project },
        { op: 'rules', reset: true },
        { op: 'validate', frame: 4 },
      ).ok,
    ).toBe(false);
    expect(clip.project.bendRules).toBeUndefined();
  });

  it('checks the entire inclusive range, keeps fractional keys and fixes sparse FK peaks first', () => {
    const clip = fresh();
    const result = batch(
      clip,
      { op: 'key', frame: 6, bends: { elbow_l: 168, knee_r: 161 } },
      { op: 'key', frame: 8.5, bends: { elbow_r: 175 } },
      { op: 'key', frame: 12, bends: { elbow_l: 39, knee_r: 12, elbow_r: 60, knee_l: 167 } },
    );
    const source = { ...clip, project: result.project };
    const before = clone(source);
    const corrected = batch(source, { op: 'fix' }, { op: 'validate' });
    expect(corrected.ok).toBe(true);
    expect(corrected.results[0]).toMatchObject({
      before: { framesChecked: 14, ok: false },
      after: { ok: true },
      blocked: [],
    });
    const { failures } = validateMotion(sampler, source);
    expect(failures.map((f) => f.frame)).toEqual(expect.arrayContaining([5, 6, 7, 8.5, 12]));
    expect(trackFrames(corrected.project.tracks.forearm_l)).toEqual([0, 6, 12]);
    expect(corrected.project.tracks.root).toEqual(source.project.tracks.root);
    expect(source).toEqual(before);
    expect(batch({ ...clip, project: corrected.project }, { op: 'fix' }).edited).toBe(false);
  });

  it('isolates a fold between two IK hand keys and corrects only the target', () => {
    const clip = fresh(4);
    sampler.solve(clip, 0);
    const start = sampler.rig.position('upperarm_l');
    const point = (x: number) =>
      start
        .clone()
        .add(new Vector3(x, 0, 0.05))
        .toArray();
    const { project } = batch(
      clip,
      // This deliberately crosses the chest with a fixed hand orientation.
      // Exclude wrist rotation to isolate the fold on the intervening frame.
      { op: 'rules', bones: { hand_l: { enabled: false } } },
      { op: 'mode', frame: 0, limb: 'arm_l', mode: 'ik' },
      { op: 'key', frame: 0, controls: { hand_l: { p: point(-0.36) } }, interpolation: 'linear' },
      { op: 'key', frame: 4, controls: { hand_l: { p: point(0.36) } } },
    );
    const test = { ...clip, project };
    expect(validateMotion(sampler, test, 0).ok).toBe(true);
    expect(validateMotion(sampler, test, 4).ok).toBe(true);
    const issues = validateMotion(sampler, test);
    expect(issues.failures).toMatchObject([
      { frame: 2, mode: 'ik', id: 'elbow_l', control: 'hand_l' },
    ]);
    const repaired = batch(test, { op: 'fix' });
    expect(repaired.ok).toBe(true);
    expect(repaired.project.limbModes).toEqual(project.limbModes);
    expect(repaired.project.tracks.elbow_l).toEqual(project.tracks.elbow_l);
    expect(repaired.project.tracks.forearm_l).toEqual(project.tracks.forearm_l);
    expect(trackFrames(repaired.project.tracks.hand_l)).toEqual([0, 2, 4]);
    project.tracks.hand_l.keyLock = true;
    const locked = clone(test);
    const failed = fixMotion(sampler, test);
    expect(failed).toMatchObject({
      ok: false,
      changes: [],
      blocked: [{ frame: 2, id: 'elbow_l', reason: expect.stringMatching(/locked/) }],
    });
    expect(test).toEqual(locked);
  });

  it('rechecks all four IK limbs through a moving root and preserves local target orientation', () => {
    const clip = fresh(10);
    const modes = (['arm_l', 'arm_r', 'leg_l', 'leg_r'] as const).map(
      (limb) => ({ op: 'mode', frame: 0, limb, mode: 'ik' }) as const,
    );
    const { project } = batch(
      clip,
      ...modes,
      { op: 'key', frame: 0, bends: { elbow_l: 90, elbow_r: 90, knee_l: 65, knee_r: 65 } },
      {
        op: 'key',
        frame: 5,
        controls: { root: { p: [0.4, 0.2, 0.2], rotationDeg: [0, 35, 0] } },
        bends: { elbow_l: 163, elbow_r: 168, knee_l: 171, knee_r: 152 },
      },
      { op: 'key', frame: 10, bends: { elbow_l: 80, elbow_r: 95, knee_l: 100, knee_r: 110 } },
    );
    const corrected = batch({ ...clip, project }, { op: 'fix' });
    expect(corrected.results[0]).toMatchObject({
      ok: true,
      blocked: [],
      changes: expect.arrayContaining([
        expect.objectContaining({ id: 'elbow_r', mode: 'ik', frame: 5 }),
        expect.objectContaining({ id: 'knee_l', mode: 'ik', frame: 5 }),
      ]),
    });
    for (const id of ['foot_l', 'foot_r', 'hand_l', 'hand_r'] as const)
      expect(sample(corrected.project.tracks[id], 5).q).toEqual(sample(project.tracks[id], 5).q);
  });
});

describe('agent edits and project compatibility', () => {
  it('modifies only requested channels, retimes, removes and exports sample data', () => {
    const clip = fresh();
    const result = batch(
      clip,
      {
        op: 'key',
        frame: 5,
        controls: { hips: { p: [0, -0.1, 0] }, chest: { rotationDeg: [10, 0, 0] } },
      },
      { op: 'key', frame: 5, controls: { chest: { rotationDeg: [20, 0, 0] } } },
      { op: 'moveKey', control: 'chest', frame: 5, to: 7.5 },
      { op: 'deleteKey', control: 'hips', frame: 5 },
      { op: 'keys', controls: ['chest'] },
      { op: 'sample', controls: ['chest'], bones: ['spine_03'] },
    );
    expect(trackFrames(result.project.tracks.chest)).toEqual([0, 7.5]);
    expect(trackFrames(result.project.tracks.hips)).toEqual([0]);
    expect(result.project.tracks.chest.curves?.px).toBeUndefined();
    expect(result.project.tracks.chest.curves?.rx?.keys[1].value).toBeCloseTo(20);
    expect(result.results[4]).toMatchObject({ tracks: { chest: { frames: [0, 7.5] } } });
    expect(result.results[5]).toMatchObject({
      frames: expect.arrayContaining([
        expect.objectContaining({ frame: 7.5 }),
        expect.objectContaining({ frame: 12 }),
      ]),
    });
  });

  it('rejects malformed or ambiguous input atomically, without dropping unkeyed drafts', () => {
    const clip = fresh(),
      original = clone(clip);
    for (const operation of [
      { op: 'key', frame: 3, controls: { unknown: { p: [0, 0, 0] } } },
      { op: 'key', frame: 3, controls: { root: { q: [0, 0, 0, 0] } } },
      { op: 'key', frame: 3, bends: { elbow_l: NaN } },
      { op: 'key', frame: 3, controls: { hand_l: { p: [0, 0, 0] } } },
      { op: 'rules', set: { elbow_l: { minDeg: 160, maxDeg: 30 } } },
      { op: 'rules', set: { elbow_l: { maxDeg: Infinity } } },
      { op: 'rules', set: { knee_l: { enabled: 1 } } },
      { op: 'rules', set: { knee_x: { maxDeg: 140 } } },
      { op: 'validate', frame: -1 },
      { op: 'validate', frame: 13 },
      { op: 'validate', fram: 6 },
      { op: 'deleteKey', control: 'hips', frame: 0 },
    ])
      expect(() =>
        runOperations(clip, sampler, [{ op: 'key', frame: 2, bends: { knee_l: 100 } }, operation]),
      ).toThrow(/operations\[1\]/);
    expect(clip).toEqual(original);
    clip.drafts = { hips: pose([0, 0.2, 0]) };
    expect(() => batch(clip, { op: 'key', frame: 2, bends: { knee_l: 89 } })).toThrow(/unkeyed/);
    const preview = batch(clip, { op: 'read', frame: 0, controls: ['hips'] });
    expect(preview.results[0]).toMatchObject({
      controls: { hips: { evaluated: { p: [0, 0.2, 0] } } },
    });
    expect(clip.drafts.hips!.p).toEqual([0, 0.2, 0]);
  });

  it('keeps authored changes on the active layer and inspects hidden first-person legs read-only', () => {
    const clip = fresh();
    const p = addAnimationLayer(clip.project, 'additive');
    const result = batch(
      { ...clip, project: p },
      { op: 'key', frame: 3, bends: { elbow_l: 164 } },
      { op: 'fix' },
      { op: 'validate' },
    );
    expect(result.ok).toBe(true);
    expect(result.project.layers![0].tracks).toEqual(clip.project.tracks);
    expect(result.project.layers![1].tracks).toBe(result.project.tracks);
    const fp = createFirstPersonAction(result.project, 'source');
    const scan = validateMotion(sampler, { ...clip, project: fp }, 3);
    expect(scan.checks.map((c) => c.id)).toEqual(['elbow_l', 'elbow_r', 'knee_l', 'knee_r']);
    expect(scan.bonesChecked).toBe(89);
    expect(() =>
      batch({ ...clip, project: fp }, { op: 'key', frame: 3, bends: { knee_l: 65 } }),
    ).toThrow(/available bend/);
  });

  it('round trips a non-active clip with rule overrides, original assets and sibling animation intact', async () => {
    const store = new StudioStore(),
      clip = fresh();
    store.patch({ project: clip.project, workspace: library(clip.project) });
    const glb = new Uint8Array(24);
    new Uint32Array(glb.buffer).set([0x46546c67, 2, 24, 4, 0x4e4f534a]);
    glb.set(new TextEncoder().encode('{}  '), 20);
    const asset = await assetHash(glb);
    store.addProp({
      name: 'Marker',
      asset,
      scale: 1,
      rotation: [0, 0, 0],
      offset: [0, 0, 0],
      visible: true,
    });
    const data = store.snapshot()!,
      second = entry(fresh().project);
    data.clips.push(second);
    const input = await encodeProject({ ...data, characterAssets: { [asset]: encode64(glb) } });
    const original = projectSaveSignature(validateLibrary(await decodeProject(input)));
    const { output, report } = await runJob(
      sampler,
      {
        operations: [
          { op: 'rules', set: { knee_r: { maxDeg: 110 } } },
          { op: 'key', frame: 4, bends: { knee_r: 130 } },
          { op: 'fix' },
        ],
      },
      input,
      second.id,
      true,
    );
    expect(report.ok).toBe(true);
    expect(report.clipId).toBe(second.id);
    expect((await decodeProject(output!)).characterAssets[asset]).toEqual(encode64(glb));
    const restored = await readProjectDocument(output!, async (id, bytes) => {
      expect(id).toBe(asset);
      expect(bytes).toEqual(glb);
    });
    expect(restored.activeId).toBe(data.activeId);
    expect(restored.clips[0]).toEqual(data.clips[0]);
    expect(restored.clips[1].project.bendRules?.knee_r?.maxDeg).toBe(110);
    expect(validateMotion(sampler, restored.clips[1]).ok).toBe(true);
    expect(projectSaveSignature(restored)).not.toBe(original);
    expect(projectSaveSignature(validateLibrary(await decodeProject(input)))).toBe(original);
  });

  it('accepts legacy JSON with no rules and rejects invalid rule metadata', async () => {
    const clip = fresh(),
      input = new TextEncoder().encode(JSON.stringify(clip.project));
    const { output, report } = await runJob(
      sampler,
      { operations: [{ op: 'validate' }] },
      input,
      undefined,
      true,
    );
    expect(report.ok).toBe(true);
    const loaded = validateLibrary(await decodeProject(output!));
    expect(loaded.clips[0].project.bendRules).toBeUndefined();
    expect(evaluate(loaded.clips[0].project, 3)).toEqual(evaluate(clip.project, 3));
    expect(() =>
      validateProject({ ...clip.project, bendRules: { knee_l: { maxDeg: -1 } } }),
    ).toThrow(/knee_l/);
  });

  it('supports dry runs, stale edit rejection and one-step undo in the live store', () => {
    const store = new StudioStore(),
      clip = fresh();
    store.patch({
      project: clip.project,
      workspace: library(clip.project),
      ready: true,
      frame: 4,
      playing: true,
    });
    const agent = liveAgent(store, () => sampler.rig);
    const ops: Operation[] = [{ op: 'key', frame: 2, bends: { elbow_r: 169 } }, { op: 'fix' }];
    const preview = agent.run(ops, { dryRun: true });
    expect(preview.committed).toBe(false);
    expect(store.state.project).toBe(clip.project);
    expect(store.state.playing).toBe(true);
    const committed = agent.run(ops, { expectedVersion: preview.version });
    expect(committed.committed).toBe(true);
    expect(store.state.frame).toBe(4);
    expect(store.state.playing).toBe(false);
    expect(() => agent.run(ops, { expectedVersion: preview.version })).toThrow(/changed/);
    store.undo();
    expect(store.state.project).toEqual(clip.project);
    store.redo();
    expect(trackFrames(store.state.project!.tracks.forearm_r)).toEqual([0, 2]);
  });
});

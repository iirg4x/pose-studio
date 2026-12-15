import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { inspectGait } from '../src/agent/inspectGait';
import type { refineWalk } from '../src/agent/refineWalk';
import type { Clip, PoseSampler } from '../src/agent/poseSampler';
import { blankProject } from '../src/core/assets';
import { clone, sample } from '../src/core/model';

let sampler: PoseSampler, take: Clip;
const readJob = async (name: string) =>
  JSON.parse(await readFile('docs/agent/' + name + '.json', 'utf8'));
const inspect = { op: 'gait' };
const pass = { op: 'refineWalk', favor: 'r', relaxHands: true };
type Gait = ReturnType<typeof inspectGait>;
type Pass = ReturnType<typeof refineWalk>;
const run = (operations: unknown[], c = take) => runOperations(c, sampler, operations);
beforeAll(async () => {
  const file = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
  );
  const { create, operations } = await readJob('walk-cycle');
  const source = {
    project: { ...blankProject(sampler.rig.restControls), ...create },
    frame: 0,
    drafts: {},
  };
  const made = run(operations, source);
  expect(made.ok).toBe(true);
  take = { ...source, project: made.project };
}, 60000);

describe('walking review and reversible refinements', () => {
  it('returns the authoring ranges and reviews both strikes across the translated seam without mutating the source', () => {
    const saved = clone(take);
    const q = run([{ op: 'describe' }, inspect]);
    expect(q.results[0]).toMatchObject({
      overground: { stanceWidthM: [0.135, 0.34], clearanceM: [0.005, 0.12] },
      operationFields: { refineWalk: expect.arrayContaining(['rise', 'roll', 'favor']) },
    });
    const g = q.results[1] as Gait;
    expect(g.review.strides).toHaveLength(2);
    expect(g.review.strides.map((s) => s.side)).toEqual(['l', 'r']);
    expect(g.review.strides[1].values.hipTurn).toBeGreaterThan(8);
    expect(g.review.strides[1].values.counterTurn).toBeGreaterThan(13);
    for (const joint of ['head', 'foot', 'pelvis', 'hand']) {
      expect(g.review.cues).toContainEqual(
        expect.objectContaining({
          joint,
          frame: expect.any(Number),
          side: 'l',
          measured: expect.any(Number),
          action: expect.any(String),
        }),
      );
    }
    expect(q.edited).toBe(false);
    expect(q.checked).toBeNull();
    expect(q.project).toEqual(saved.project);
    expect(take).toEqual(saved);
  });
  it('moves the body, preserves time, route and planted marks and resolves each load', async () => {
    const saved = clone(take);
    const job = await readJob('refine-walk');
    const q = run(job.operations),
      r = q.results[0] as Pass;
    expect(q.ok).toBe(true);
    expect(q.edited).toBe(true);
    expect(q.checked).toBe('clip');
    expect(r.reason).toBe('accepted');
    expect(r.controls).toEqual(
      expect.arrayContaining(['hips', 'head', 'hand_r', 'foot_l', 'upperarm_r']),
    );
    expect(r.after.bonesChecked).toBe(89);
    expect(r.after.physics).toMatchObject({
      effortSamples: 65,
      dynamicSamples: 65,
      loopTravel: [0, 0, 1.43],
      distributionCounts: { solved: 65, unresolved: 0, infeasible: 0 },
    });
    expect(r.after.physics!.peak.driftMm).toBeLessThan(0.02);
    expect(r.reviewAfter.meanDeparture!).toBeLessThan(r.reviewBefore.meanDeparture!);
    expect(r.reviewAfter).toEqual((q.results[1] as Gait).review);
    for (const [i, a] of r.reviewBefore.strides.entries()) {
      const b = r.reviewAfter.strides[i];
      expect([b.side, b.from, b.to]).toEqual([a.side, a.from, a.to]);
      expect(b.values.headNod!).toBeGreaterThan(a.values.headNod!);
      expect(b.values.verticalTravel!).toBeGreaterThan(a.values.verticalTravel!);
      expect(b.values.heelLowering!).toBeGreaterThan(a.values.heelLowering!);
      expect(b.values.supportBend!).toBeLessThan(15);
    }
    for (const k of ['loop', 'limbModes', 'end', 'fps', 'physicalModel'] as const)
      expect(q.project[k]).toEqual(saved.project[k]);
    for (const k of ['root', 'chest', 'knee_l', 'toe_r', 'camera'] as const) {
      expect(q.project.tracks[k]).toEqual(saved.project.tracks[k]);
    }
    expect(sample(q.project.tracks.hand_l, 8).grip[2]).toBeLessThan(
      sample(saved.project.tracks.hand_l, 8).grip[2],
    );
    expect(take).toEqual(saved);
  }, 90000);
  it('validates the saved and reopened candidate with identical cues and pressure coverage', async () => {
    const source = await runJob(sampler, await readJob('walk-cycle'), undefined, undefined, true);
    const saved = await runJob(
      sampler,
      await readJob('refine-walk'),
      source.output,
      undefined,
      true,
    );
    expect(saved.report).toMatchObject({ ok: true, edited: true, checked: 'clip' });
    const opened = await runJob(
      sampler,
      { operations: [inspect, { op: 'audit' }] },
      saved.output,
      source.report.clipId,
    );
    expect(opened.report).toMatchObject({ ok: true, edited: false, checked: 'clip' });
    expect(opened.report.results[0]).toEqual(saved.report.results[1]);
    expect(opened.report.results[1]).toMatchObject({
      physics: { distributionCounts: { solved: 65, infeasible: 0, unresolved: 0 } },
    });
  }, 90000);
  it('can leave the hands, head and arms exactly as authored', () => {
    const q = run([{ ...pass, arms: false, gaze: false, relaxHands: false }]);
    expect(q.ok).toBe(true);
    for (const id of [
      'head',
      'neck_01',
      'hand_l',
      'forearm_r',
      'upperarm_l',
      'shoulder_r',
      'wrist_r',
    ] as const)
      expect(q.project.tracks[id]).toEqual(take.project.tracks[id]);
  }, 90000);
  it('preserves every original key if a requested edit is blocked', () => {
    const src = clone(take);
    src.project.tracks.head.keyLock = true;
    const saved = clone(src);
    const q = run([pass], src);
    expect(q.results[0]).toMatchObject({
      controls: [],
      attempts: expect.arrayContaining([
        expect.objectContaining({ reason: expect.stringMatching(/locked/i) }),
      ]),
    });
    expect(q.edited).toBe(false);
    expect(q.project).toEqual(saved.project);
    expect(src).toEqual(saved);
  }, 60000);
  it('keeps invalid motion visible to the caller without attempting a style repair', () => {
    const invalid = run([
      { op: 'key', frame: 8, controls: { head: { rotationDeg: [142, 0, 0] } } },
    ]);
    const source = { ...take, project: invalid.project };
    const bad = run([pass], source);
    expect(bad.ok).toBe(false);
    expect(bad.edited).toBe(false);
    expect(bad.results[0]).toMatchObject({
      attempts: [],
      controls: [],
      after: {
        ok: false,
        failures: expect.arrayContaining([expect.objectContaining({ frame: 8, bone: 'head' })]),
      },
    });
    expect(bad.project).toEqual(source.project);
  }, 30000);
  it('does not invent an edit at zero strength', () => {
    const q = run([{ ...pass, strength: 0 }]);
    expect(q.edited).toBe(false);
    expect(q.project).toEqual(take.project);
  }, 30000);
  it.each([
    { strength: -1 },
    { strength: 1.1 },
    { favor: 'either' },
    { gaze: 2 },
    { rise: 'no' },
    { arms: 0 },
    { roll: null },
    { relaxHands: 'yes' },
    { force: true },
  ])('rejects invalid options %o', (params) => {
    expect(() => run([{ ...pass, ...params }])).toThrow();
  });
  it('rejects a moving floor and preserves the input', () => {
    const c = clone(take);
    c.project.physicalModel!.groundVelocity = [0, 0, -1];
    const saved = clone(c);
    expect(() => run([pass], c)).toThrow(/still floor/);
    expect(c).toEqual(saved);
  });
});

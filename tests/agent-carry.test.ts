import { readFile } from 'node:fs/promises';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeProject } from '../shared/project-codec.mjs';
import { blankProject } from '../src/core/assets';
import { validateLibrary } from '../src/core/library';
import { clone, pose, sample } from '../src/core/model';
import { loadAgentRig, runJob } from '../src/agent/headless';
import { runOperations } from '../src/agent/commands';
import type { Clip, PoseSampler } from '../src/agent/poseSampler';
import { physicalSettings, type Payload } from '../src/agent/physicalModel';
import { caseGrip } from '../src/agent/carry';
import { attachCase, caseAsset } from '../src/agent/caseAsset';
import { bodyState, reaction } from '../src/agent/centroidal';
import { capsuleGap, boxDepth, obstacleOverlap, payloadPose } from '../src/agent/payloadBox';
import { exportMotion } from '../src/agent/exportMotion';
import type { validateMotion } from '../src/agent/validation';
import { planWalk } from '../src/agent/planWalk';

let sampler: PoseSampler, model: Uint8Array;
beforeAll(async () => {
  model = Uint8Array.from(await readFile('public/assets/manny.glb'));
  sampler = await loadAgentRig(model.slice().buffer);
});
const fresh = (): Clip => ({
  project: { ...blankProject(sampler.rig.restControls), fps: 30, end: 32 },
  frame: 0,
  drafts: {},
});
const carry = { side: 'l', massKg: 5 } as const;
const loop = {
  op: 'walk',
  drive: 'overground',
  steps: 'auto',
  cycle: true,
  lead: 'r',
  distance: 1.43,
  rhythm: { seed: 31, variation: 0.7 },
  carry,
};
const physics = (result: unknown) => (result as ReturnType<typeof validateMotion>).physics!;

describe('inertia and contact of an oriented load', () => {
  const item: Payload = { body: 'hand_l', massKg: 12, box: { sizeM: [2, 4, 6] } };
  const load = (yaw: number) => payloadPose(item, () => new Matrix4().makeRotationY(yaw));
  it('includes all three principal directions in spin, torque and rotational energy', () => {
    const cfg = physicalSettings(sampler, fresh(), { payloads: [item], massKg: 75 });
    const at = (angle: number) =>
      bodyState(
        cfg,
        () => new Vector3(),
        [load(angle)],
        [],
        () => new Quaternion(),
      );
    const spin = reaction(at(-0.001), at(0), at(0.001), 1000, cfg);
    const speed = 1000 * Math.sin(0.001),
      inertia = (12 * (2 ** 2 + 6 ** 2)) / 12;
    expect(spin.force.y).toBeCloseTo(87 * cfg.gravityMps2, 9);
    expect(spin.kineticJ).toBeCloseTo(0.5 * inertia * speed ** 2, 9);
    expect(spin.angularMomentum.y).toBeCloseTo(inertia * speed, 9);
    expect(spin.moment.length()).toBeCloseTo(0, 9);
    const acc = reaction(at(0.000001), at(0), at(0.000001), 1000, cfg);
    expect(acc.moment.y).toBeCloseTo(inertia * 2, 6);
  });
  it('tests rotated volumes against a link, sphere, wall and another load', () => {
    const box = load(Math.PI / 2).box!,
      a = new Vector3(-4, 0, 1.3),
      b = new Vector3(4, 0, 1.3);
    expect(capsuleGap(box, a, b)).toBeCloseTo(0.3, 8);
    expect(obstacleOverlap(box, { name: 'shelf', min: [-1, 1.8, -2], max: [3, 4, 0] })).toBeCloseTo(
      0.2,
    );
    expect(obstacleOverlap(box, { name: 'ball', center: [3.4, 0, 0], radius: 0.5 })).toBeCloseTo(
      0.1,
    );
    const other = load(0).box!;
    other.center.set(3.95, 0, 0);
    expect(boxDepth(box, other)).toBeCloseTo(0.05);
    other.center.x += 0.1;
    expect(boxDepth(other, box)).toBeLessThan(0);
  });
  it('protects authored prop tracks, including an orphan, and refuses invalid physical settings', () => {
    const p = fresh().project;
    p.tracks['prop:case_l'] = {
      keys: [{ frame: 0, ...pose([0, 0, 0.2]) }],
      spaces: [],
      interpolation: 'smooth',
    };
    const before = clone(p);
    expect(() => attachCase(p, carry)).toThrow(/already in use/);
    expect(p).toEqual(before);
    for (const invalid of [
      null,
      [],
      { side: 'both', massKg: 4 },
      { side: 'l' },
      { ...carry, massKg: -1 },
      { ...carry, speed: 5 },
    ]) {
      expect(() =>
        planWalk({ distance: 1.43, cycle: true, carry: invalid as never }, 30, 32, 0),
      ).toThrow();
    }
    for (const bad of [
      { sizeM: [0, 1, 2] },
      { sizeM: [1, 1, 1], rotation: [0, 0, 0, 0] },
      { sizeM: [1, 1, 1], prop: 'prop:case_l' },
      { sizeM: [1, 1, 1], handle: { center: [0, 1, 0], radiusM: -1, spanM: 0.3 } },
    ])
      expect(() =>
        physicalSettings(sampler, fresh(), { payloads: [{ ...item, box: bad as never }] }),
      ).toThrow();
  });
});

describe('making and editing a carried take', () => {
  let clip: Clip;
  beforeAll(() => {
    const r = runOperations(fresh(), sampler, [loop]);
    expect(r.ok).toBe(true);
    expect(physics(r.results[0])).toMatchObject({
      coverage: { complete: true, gaps: [] },
      effortSamples: 65,
      boxes: [{ body: 'hand_l', massKg: 5, prop: 'prop:case_l' }],
    });
    clip = { ...fresh(), project: r.project };
  }, 60000);
  it('reports the actual hand, side and frame then repairs only the keyed grip', () => {
    const before = clone(clip);
    const result = runOperations(clip, sampler, [
      { op: 'key', frame: 16, controls: { hand_l: { grip: [0, 0, 0, 0, 0] } } },
      { op: 'audit' },
      { op: 'fix' },
      { op: 'audit' },
    ]);
    expect(result.results[1]).toMatchObject({
      ok: false,
      failures: [
        {
          kind: 'physical',
          rule: 'openGrip',
          frame: 16,
          control: 'hand_l',
          side: 'left',
          unit: 'mm',
          other: 'prop:case_l',
        },
      ],
    });
    const issue = physics(result.results[1]).failures[0];
    expect(issue.measured).toBeGreaterThan(issue.limit);
    expect(result.results[2]).toMatchObject({
      ok: true,
      changes: [{ control: 'hand_l', frames: [16], rule: 'openGrip' }],
      blocked: [],
    });
    expect(result.ok).toBe(true);
    expect(sample(result.project.tracks.hand_l, 16).grip).toEqual(caseGrip);
    const { hand_l: _, ...others } = result.project.tracks;
    const { hand_l: __, ...initial } = before.project.tracks;
    expect(others).toEqual(initial);
    expect(clip).toEqual(before);
  }, 60000);
  it('leaves a moved case blocked and identifies obstacles by name', () => {
    const moved = runOperations(clip, sampler, [
      { op: 'key', frame: 16, controls: { 'prop:case_l': { p: [0, 0.1, 0] } } },
      { op: 'key', frame: 32, controls: { 'prop:case_l': { p: [0, 0, 0] } } },
      { op: 'fix' },
    ]);
    expect(moved.ok).toBe(false);
    expect(moved.results.at(-1)).toMatchObject({
      changes: [],
      blocked: [{ frame: 16 }],
      after: {
        failures: [{ rule: 'loadAttachment', control: 'prop:case_l', frame: 16, side: 'left' }],
      },
    });
    const clean = runOperations(clip, sampler, [{ op: 'audit', trace: true }]);
    const center = physics(clean.results[0]).samples![0].boxes![0].center;
    const bad = clone(clip);
    bad.project.physicalModel!.obstacles = [{ name: 'stand', center, radius: 0.04 }];
    const hit = runOperations(bad, sampler, [{ op: 'audit' }]);
    expect(hit.ok).toBe(false);
    expect(physics(hit.results[0]).failures).toContainEqual(
      expect.objectContaining({ bone: 'prop:case_l', rule: 'obstacle', other: 'obstacle:stand' }),
    );
  }, 60000);
  it('reopens the documented right-handed take with the same force history and a verified GLB', async () => {
    const job = JSON.parse(await readFile('docs/agent/carry.json', 'utf8'));
    const { report: r, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(r.ok).toBe(true);
    const doc = await decodeProject(output!);
    expect(doc.characterAssets).toHaveProperty(caseAsset().hash);
    const saved = validateLibrary(doc).clips[0].project;
    expect(saved.props?.['prop:case_r']).toMatchObject({ visible: true, asset: caseAsset().hash });
    expect(r.results[3]).toMatchObject({ review: { referenceExcluded: 'loaded' } });
    const q = physics(r.results[4]);
    expect(q).toMatchObject({
      totalKg: 87,
      coverage: { complete: true, gaps: [] },
      effortSamples: 311,
      boxes: [{ prop: 'prop:case_r', massKg: 12, body: 'hand_r' }],
    });
    expect(q.boxes![0].minClearanceMm).toBeGreaterThan(0);
    expect(q.boxes![0].maxAttachmentErrorMm).toBeLessThan(0.1);
    const { report: reopened } = await runJob(
      sampler,
      { operations: job.operations.slice(3) },
      output,
      r.clipId,
    );
    expect(reopened.ok).toBe(true);
    expect(reopened.results[0]).toEqual(r.results[3]);
    expect(physics(reopened.results[1]).samples).toEqual(q.samples);
    const baked = await exportMotion(output!, model, 'glb');
    expect(baked.report).toMatchObject({
      ok: true,
      props: ['prop:case_r'],
      otherAssets: true,
      verification: { samples: 313 },
    });
    expect(baked.output!.length).toBeGreaterThan(model.length);
  }, 120000);
});

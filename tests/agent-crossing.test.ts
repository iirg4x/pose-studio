import { readFile } from 'node:fs/promises';
import { Matrix4, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeProject } from '../shared/project-codec.mjs';
import { blankProject } from '../src/core/assets';
import { validateLibrary } from '../src/core/library';
import { clone, pose } from '../src/core/model';
import { loadAgentRig, runJob } from '../src/agent/headless';
import { runOperations } from '../src/agent/commands';
import type { Clip, PoseSampler } from '../src/agent/poseSampler';
import { physicalSettings } from '../src/agent/physicalModel';
import { lowSole, obstacleAlignment } from '../src/agent/soleCrossing';
import { attachBeam, beamModel } from '../src/agent/sceneProps';
import { planWalk } from '../src/agent/planWalk';
import { motionAudit } from '../src/agent/motionAudit';
import { exportMotion } from '../src/agent/exportMotion';
import type { LowBox } from '../src/agent/crossing';
import type { validateMotion } from '../src/agent/validation';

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
const box: LowBox = { name: 'beam', min: [-0.44, 0, 1], max: [0.44, 0.1, 1.06] };
const physics = (result: unknown) => (result as ReturnType<typeof validateMotion>).physics!;
const id = 'prop:step_beam';
const request = { distance: 5.2, stepOver: { heightM: 0.12, atM: 2.4 } };

describe('clearance, placement and route constraints', () => {
  it('clips a sloping sole at vertices, edges and a tiny interior corner', () => {
    const points = [
      [-1, 1, 0],
      [1, 3, 0],
      [-1, 3, 2],
      [1, 5, 2],
    ].map(([x, y, z]) => new Vector3(x, y, z));
    expect(lowSole(points, box)?.y).toBeCloseTo(2.56, 9);
    expect(lowSole(points, { ...box, min: [-3, 0, 1], max: [3, 0.1, 1.00001] })?.y).toBeCloseTo(
      2,
      9,
    );
    expect(lowSole(points, { ...box, min: [-1, 0, -2], max: [2, 0.1, 1] })).toEqual(points[0]);
    expect(lowSole(points, { ...box, min: [2, 0, 1], max: [3, 0.1, 2] })).toBeUndefined();
    const aligned = new Matrix4().makeTranslation(0, 0.05, 1.03);
    expect(obstacleAlignment(box, aligned)).toBeCloseTo(0, 9);
    expect(obstacleAlignment(box, aligned.scale(new Vector3(2, 1, 1)))).toBeCloseTo(0.44, 9);
  });
  it('keeps the duration, destinations and standing time on either lead side', () => {
    for (const lead of ['l', 'r'] as const) {
      const plan = planWalk(
        { ...request, lead, rest: { beforeSeconds: 0.5, afterSeconds: 0.75 } },
        30,
        230,
        0.16,
      );
      const crossing = plan.crossing!;
      expect(crossing.box.min[1]).toBeCloseTo(0.16);
      expect(crossing.box.max[1]).toBeCloseTo(0.28);
      expect(plan.steps[crossing.index].side).toBe(crossing.leading);
      expect(plan.steps[crossing.index - 1].to[2]).toBeLessThan(crossing.box.min[2]);
      expect(plan.steps[crossing.index].to[2]).toBeGreaterThan(crossing.box.max[2]);
      expect(plan.steps[0].lift).toBeGreaterThan(15);
      expect(plan.steps.at(-1)!.land).toBeLessThan(230 - 22);
      expect(plan.travelM).toBe(5.2);
      expect(plan.end).toBe(230);
    }
  });
  it('rejects impossible or unsupported paths, and protects an existing prop track', () => {
    for (const stepOver of [
      null,
      [],
      {},
      { heightM: 0.2 },
      { heightM: 0.1, atM: 0.09 },
      { heightM: 0.1, depthM: 0.19 },
      { heightM: 0.1, marginM: -0.1 },
      { heightM: 0.1, tip: true },
    ])
      expect(() => planWalk({ ...request, stepOver: stepOver as never }, 30, 192, 0)).toThrow();
    expect(() => planWalk({ ...request, cycle: true }, 30, 192, 0)).toThrow(/straight, finite/);
    expect(() => planWalk({ ...request, turn: { yawDeg: 45 } }, 30, 192, 0)).toThrow(
      /straight, finite/,
    );
    expect(() => planWalk({ ...request, distance: 1.7, steps: 4 }, 30, 98, 0)).toThrow();
    const clip = fresh();
    for (const o of [
      { ...box, prop: id },
      { ...box, marginM: -0.1 },
      { ...box, min: [0, 0.02, 1], marginM: 0.01 },
    ])
      expect(() => physicalSettings(sampler, clip, { obstacles: [o as LowBox] })).toThrow();
    clip.project.tracks[id] = {
      keys: [{ frame: 0, ...pose([0, 0, 1]) }],
      spaces: [],
      interpolation: 'smooth',
    };
    const before = clone(clip);
    expect(() => attachBeam(clip.project, box)).toThrow(/already in use/);
    expect(clip).toEqual(before);
  });
  it('detects a whole shoe going through a thin bar between two display frames', () => {
    const clip = fresh();
    clip.project.end = 1;
    clip.project.tracks.root.keys = [
      { frame: 0, ...pose([0, 0, 0]) },
      { frame: 1, ...pose([0, 0, 2]) },
    ];
    const q = motionAudit(
      sampler,
      clip,
      { substeps: 1, obstacles: [{ ...box, min: [-0.5, 0, 0.49], max: [0.5, 0.15, 0.5] }] },
      true,
    );
    expect(q.samples?.every((s) => !s.crossings)).toBe(true);
    expect(q.additionalSoleSamples).toBeGreaterThan(0);
    expect(q.failures).toContainEqual(
      expect.objectContaining({ rule: 'obstacleClearance', other: 'obstacle:beam' }),
    );
    expect(q.crossings![0].from).toBeGreaterThan(0);
    expect(q.crossings![0].to).toBeLessThan(1);
  });
});

describe('a saved, dynamic crossing', () => {
  let clip: Clip, result: ReturnType<typeof motionAudit>, output: Uint8Array;
  beforeAll(async () => {
    const job = JSON.parse(await readFile('docs/agent/step-over.json', 'utf8'));
    const saved = await runJob(sampler, job, undefined, undefined, true);
    output = saved.output!;
    const r = saved.report;
    expect(r.ok).toBe(true);
    const plan = r.results[1] as ReturnType<typeof planWalk>;
    expect(r.results[2]).toMatchObject({ steps: plan.steps, drive: { crossing: plan.crossing } });
    expect(r.results[3]).toMatchObject({ review: { crossing: expect.any(Array) } });
    result = physics(r.results[4]);
    const decoded = await decodeProject(output);
    const hash = beamModel(plan.crossing!.box).model.hash;
    expect(decoded.characterAssets).toHaveProperty(hash);
    clip = validateLibrary(decoded).clips[0];
    expect(clip.project.props?.[id]).toMatchObject({ visible: true, asset: hash });
    expect(clip.project.tracks[id].following?.[0]).toMatchObject({ target: 'world' });
  }, 120000);
  it('finds different lead and trail events and preserves all force samples on reopen', () => {
    const q = motionAudit(sampler, clip, clip.project.physicalModel!, true);
    expect(q).toMatchObject({
      ok: true,
      obstacleProps: [id],
      effortSamples: 767,
      sampleHz: 120,
      coverage: { complete: true, gaps: [] },
    });
    expect(q.additionalSoleSamples).toBeGreaterThan(0);
    expect(q.crossings).toEqual(result.crossings);
    expect(q.samples).toEqual(result.samples);
    expect(q.samples!.every((s) => s.obstacleProps?.[0].errorMm === 0)).toBe(true);
    expect(q.crossings?.map((x) => x.side)).toEqual(['r', 'l']);
    for (const span of q.crossings!) {
      expect(span.clearanceMm).toBeGreaterThan(span.minimumMm);
      expect(span.frame).toBeGreaterThanOrEqual(span.from);
      expect(span.frame).toBeLessThanOrEqual(span.to);
      expect(Math.abs(span.point[1] * 1000 - 120 - span.clearanceMm)).toBeLessThan(0.001);
    }
    const lead = q.crossings![0];
    const discrete = Math.min(
      ...q.samples!.flatMap(
        (s) => s.crossings?.filter((x) => x.side === 'r').map((x) => x.clearanceMm) ?? [],
      ),
    );
    expect(lead.clearanceMm).toBeLessThan(discrete);
    const bad = clone(clip.project.physicalModel!);
    const margin = (discrete + lead.clearanceMm) / 2;
    (bad.obstacles![0] as LowBox).marginM = margin / 1000;
    const fail = motionAudit(sampler, clip, bad);
    const miss = fail.failures.find((q) => q.rule === 'obstacleClearance')!;
    expect(miss).toMatchObject({
      bone: 'foot_r',
      side: 'right',
      other: 'obstacle:Low beam',
      measured: lead.clearanceMm,
      frame: lead.frame,
      unit: 'mm',
      comparison: 'minimum',
    });
    expect(miss.control).toBeTruthy();
    expect(miss.limit).toBeCloseTo(margin, 5);
    expect(miss.excess).toBeCloseTo(margin - lead.clearanceMm, 5);
    expect(fail.ok).toBe(false);
  }, 60000);
  it('reports a displaced prop and refuses a mismatched collision shape', () => {
    const scaled = clone(clip);
    scaled.project.props![id]!.scale = 1.13;
    const fail = motionAudit(sampler, scaled, scaled.project.physicalModel!);
    expect(fail.failures).toContainEqual(
      expect.objectContaining({
        rule: 'obstaclePlacement',
        bone: id,
        control: id,
        from: 0,
        to: 192,
      }),
    );
    const bad = clone(clip.project.physicalModel!);
    (bad.obstacles![0] as LowBox).max[1] += 0.01;
    expect(() => motionAudit(sampler, clip, bad)).toThrow(/dimensions differ/);
  }, 60000);
  it('protects the intentional high steps from level walking edits', () => {
    const r = runOperations(clip, sampler, [{ op: 'refineWalk' }]);
    expect(r.results[0]).toMatchObject({
      controls: [],
      reason: expect.stringMatching(/obstacle clearance/),
    });
    expect(r.project.tracks).toEqual(clip.project.tracks);
  }, 60000);
  it('bakes and verifies the static beam and animated body together', async () => {
    const baked = await exportMotion(output, model, 'glb');
    expect(baked.report).toMatchObject({
      ok: true,
      props: [id],
      otherAssets: true,
      verification: { samples: 769 },
    });
    expect(baked.output!.length).toBeGreaterThan(model.length);
  }, 120000);
});

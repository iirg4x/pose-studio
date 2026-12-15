import { readFile } from 'node:fs/promises';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeProject } from '../shared/project-codec.mjs';
import { blankProject } from '../src/core/assets';
import { validateLibrary } from '../src/core/library';
import { clone, sample, type V3 } from '../src/core/model';
import { runOperations } from '../src/agent/commands';
import { exportMotion } from '../src/agent/exportMotion';
import { loadAgentRig, runJob } from '../src/agent/headless';
import { keyControl } from '../src/agent/keys';
import { motionAudit } from '../src/agent/motionAudit';
import { physicalSettings, type PhysicalModel } from '../src/agent/physicalModel';
import type { Clip, PoseSampler } from '../src/agent/poseSampler';
import type { press } from '../src/agent/press';
import { fixMotion } from '../src/agent/validation';

const cap = 'prop:press_cap_r',
  post = 'prop:press_post_r',
  marker = 'index_03_r';
let sampler: PoseSampler, model: Uint8Array;
beforeAll(async () => {
  model = Uint8Array.from(await readFile('public/assets/manny.glb'));
  sampler = await loadAgentRig(model.slice().buffer);
});
const fresh = (): Clip => ({
  project: { ...blankProject(sampler.rig.restControls), fps: 30, end: 72 },
  frame: 0,
  drafts: {},
});
const pressAt = {
  op: 'press',
  side: 'r',
  target: [-0.27, 1.32, 0.69],
  from: 5,
  arrive: 28,
  leave: 42,
  to: 66,
};

describe('reaching a world mark', () => {
  it('uses a free left hand, supports unloaded contact and preserves the original take', () => {
    const original = fresh(),
      saved = clone(original);
    const r = runOperations(original, sampler, [
      { op: 'react', posture: 'upright' },
      { ...pressAt, side: 'l', forceN: 0, target: [0.27, 1.33, 0.68] },
    ]);
    expect(r.ok).toBe(true);
    const a = r.results[1] as ReturnType<typeof press>;
    expect(a.contact).toMatchObject({
      marker: 'index_03_l',
      effector: 'hand_l',
      target: [0.27, 1.33, 0.68],
    });
    expect(a.worst.errorMm).toBeLessThan(0.3);
    expect(r.project.physicalModel?.loads ?? []).toHaveLength(0);
    expect(r.project.props).toEqual({});
    expect(original).toEqual(saved);
  }, 60000);
  it('protects incompatible tracks, invalid dimensions and timing', () => {
    const original = fresh(),
      saved = clone(original);
    expect(() => runOperations(original, sampler, [pressAt])).toThrow(/planted take/);
    for (const bad of [
      { side: 'x' },
      { arrive: 6 },
      { target: [1, 2] },
      { direction: [0, 0, 0] },
      { forceN: -1 },
      { travelM: 0.016, forceN: 0 },
      { travelM: 0.5 },
      { travelM: 0.016, direction: [0, 1, 1] },
    ])
      expect(() => runOperations(original, sampler, [{ ...pressAt, ...bad }])).toThrow();
    expect(() => runOperations(original, sampler, [{ op: 'react', posture: 'wrong' }])).toThrow(
      /upright/,
    );
    expect(original).toEqual(saved);
  });
  it('fits a translated body, keeps the panel still and measures the force on the correct side', () => {
    const base = runOperations(fresh(), sampler, [{ op: 'react', posture: 'upright' }]);
    const clip: Clip = { project: base.project, frame: 0, drafts: {} };
    for (let f = 0; f <= clip.project.end; f++)
      keyControl(clip.project, 'root', f, { p: [0.35, 0, 2.65] });
    for (const c of clip.project.physicalModel!.contacts!) {
      c.target![0] += 0.35;
      c.target![2] += 2.65;
    }
    const target: V3 = [0.08, 1.32, 3.34];
    const r = runOperations(clip, sampler, [
      { ...pressAt, target, travelM: 0.014, forceN: 11, direction: [-0.1, 0, 1] },
    ]);
    expect(r.ok).toBe(true);
    const solved = { ...clip, project: r.project };
    const q = motionAudit(sampler, solved, r.project.physicalModel!, true);
    expect(q.presses?.[0]).toMatchObject({
      peakFrame: 35,
      peakDepthMm: 14,
      peakForceN: 11,
      maxPlacementErrorMm: 0,
    });
    const at = q.samples!.find((s) => s.frame === 35)!;
    expect(at.contacts.find((c) => c.marker === marker)?.driftMm).toBeLessThan(0.25);
    expect(at.loads[0].forceN[0]).toBeGreaterThan(1);
    expect(at.loads[0].forceN[2]).toBeLessThan(-10);
    expect(at.dynamics?.cop?.[2]).toBeGreaterThan(2.6);
    for (const f of [0, 10, 35, 72])
      expect(
        new Vector3(...sampler.solve(solved, f)[post].p).distanceTo(new Vector3(...target)),
      ).toBeLessThan(1e-6);
  }, 60000);
});

describe('a spring press after saving and reopening', () => {
  let clip: Clip,
    physics: PhysicalModel,
    checked: ReturnType<typeof motionAudit>,
    output: Uint8Array;
  beforeAll(async () => {
    const job = JSON.parse(await readFile('docs/agent/press.json', 'utf8'));
    const r = await runJob(sampler, job, undefined, undefined, true);
    expect(r.report.ok).toBe(true);
    output = r.output!;
    const parsed = await decodeProject(output);
    clip = validateLibrary(parsed).clips[0];
    physics = clip.project.physicalModel!;
    for (const id of [cap, post] as const) {
      expect(parsed.characterAssets).toHaveProperty(clip.project.props![id]!.asset);
      expect(clip.project.tracks[id].following?.[0].target).toBe('world');
    }
    checked = motionAudit(sampler, clip, physics, true);
    expect(r.report.results.at(-1)).toMatchObject({
      physics: { presses: checked.presses, coverage: checked.coverage },
    });
  }, 120000);
  it('preserves contact between keys, settles back at rest and keeps the force clock separate', () => {
    expect(checked.ok).toBe(true);
    expect(checked.coverage.complete).toBe(true);
    expect(checked.additionalFingerSamples).toBeGreaterThan(0);
    expect(checked.samples).toHaveLength(337);
    expect(checked.dynamicSamples).toBe(335);
    const q = checked.presses![0];
    expect(q).toMatchObject({
      body: marker,
      side: 'r',
      cap,
      post,
      stiffnessNpm: 750,
      peakFrame: 41,
      peakDepthMm: 16,
      peakForceN: 12,
      maxPlacementErrorMm: 0,
    });
    expect(q.maxTipErrorMm).toBeLessThan(0.2);
    const r = checked.samples!;
    for (const f of [0, 34, 48, 84])
      expect(r[4 * f].presses![0]).toMatchObject({ depthMm: 0, forceN: 0 });
    expect(r[41 * 4].contacts).toContainEqual(
      expect.objectContaining({ effector: 'hand_r', marker }),
    );
    expect(r[41 * 4].loads[0]).toMatchObject({ body: marker, forceN: [0, 0, -12] });
    expect(Math.abs(r[41 * 4].pelvis[1] - r[0].pelvis[1])).toBeLessThan(0.006);
    for (const s of r) expect(s.presses![0].forceN).toBeCloseTo(0.75 * s.presses![0].depthMm, 5);
  });
  it('carries the reaction to the supporting feet and through each joint in the acting chain', () => {
    const free = motionAudit(sampler, clip, { ...physics, loads: [] }, true);
    const a = checked.samples![164].dynamics!,
      b = free.samples![164].dynamics!;
    expect(a.requiredFloorN[2] - b.requiredFloorN[2]).toBeCloseTo(12, 4);
    for (const id of ['hand_r', 'lowerarm_r', 'upperarm_r', 'spine_03', 'spine_01'])
      expect(a.jointLoads![id].forceN[2] - b.jointLoads![id].forceN[2]).toBeCloseTo(12, 4);
    expect(a.jointLoads!.hand_l).toEqual(b.jointLoads!.hand_l);
    const net = a.distribution!.feet.reduce(
      (q, s) => q.add(new Vector3(...s.forceN)),
      new Vector3(),
    );
    expect(net.distanceTo(new Vector3(...a.requiredFloorN))).toBeLessThan(0.05);
  }, 30000);
  it('reads edited travel, catches an off-axis cap and does not move the body to hide a displaced post', () => {
    const altered = clone(clip),
      p = altered.project;
    const key = (f: number) => p.tracks[cap].keys.find((k) => k.frame === f)!;
    key(41).p[2] -= 0.008;
    key(38).p[0] += 0.01;
    p.props![post]!.offset[0] = 0.02;
    const q = motionAudit(sampler, altered, physics, true);
    expect(q.ok).toBe(false);
    expect(q.samples![164].loads[0].forceN).toEqual([0, 0, -6]);
    for (const [bone, frame, measured] of [
      [cap, 38, 10],
      [post, 0, 20],
    ])
      expect(q.failures).toContainEqual(
        expect.objectContaining({
          rule: 'buttonPlacement',
          control: bone,
          bone,
          frame,
          measured,
          unit: 'mm',
        }),
      );
    const before = clone(p);
    const result = fixMotion(sampler, altered);
    expect(result.ok).toBe(false);
    expect(result.changes).toEqual([]);
    expect(p).toEqual(before);
  }, 30000);
  it.each(['hand_r', 'wrist_r'] as const)(
    'repairs an existing %s key and preserves the rest of the take',
    (id) => {
      const damaged = clone(clip),
        p = damaged.project;
      const key = sample(p.tracks[id], 41);
      if (id === 'hand_r') {
        key.grip[1] = 0.31;
        keyControl(p, id, 41, { grip: key.grip });
      } else
        keyControl(p, id, 41, {
          q: new Quaternion(...key.q)
            .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.15))
            .toArray(),
        });
      const before = clone(p);
      const fix = fixMotion(sampler, damaged);
      expect(fix.before.failures).toContainEqual(
        expect.objectContaining({
          rule: 'handSlip',
          bone: marker,
          frame: 41,
          side: 'right',
          control: 'hand_r',
        }),
      );
      expect(fix.ok).toBe(true);
      expect(fix.changes).toMatchObject([{ id, frames: [41], rule: 'handSlip' }]);
      for (const other of ['root', 'hips', 'foot_l', 'foot_r', post, cap] as const)
        expect(p.tracks[other]).toEqual(before.tracks[other]);
      expect(p.physicalModel).toEqual(before.physicalModel);
      expect(fix.after.physics!.coverage.complete).toBe(true);
    },
    30000,
  );
  it('rejects an invalid marker, mismatched mount, bad load and replaced geometry', () => {
    for (const patch of [
      { marker: 'index_03_l' },
      { marker: 'hand_r' },
      { marker: 'head' },
      { marker: 'spine_05' },
      { target: [0, 0, 0.1] },
      { relativeTo: post },
    ]) {
      const cfg = clone(physics);
      Object.assign(cfg.contacts!.find((c) => c.marker)!, patch);
      expect(() => physicalSettings(sampler, clip, cfg)).toThrow();
    }
    for (const patch of [
      { envelope: 'pulse' },
      { forceN: [0, 1, 2] },
      { offset: [1, 2, 3] },
      { spring: {} },
    ]) {
      const cfg = clone(physics);
      Object.assign(cfg.loads![0], patch);
      expect(() => physicalSettings(sampler, clip, cfg)).toThrow();
    }
    const fake = clone(clip);
    fake.project.props![cap]!.asset = 'c'.repeat(64);
    expect(() => motionAudit(sampler, fake, physics)).toThrow(/visible button/);
  });
  it('round-trips both moving and fixed meshes with the hand on the dense GLB clock', async () => {
    const out = await exportMotion(output, model, 'glb', undefined, 2, true, 'replay');
    expect(out.report).toMatchObject({
      ok: true,
      props: [post, cap],
      verification: { samples: 337 },
    });
  }, 60000);
});

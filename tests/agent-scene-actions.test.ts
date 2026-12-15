import { readFile } from 'node:fs/promises';
import { PerspectiveCamera, Quaternion, SkinnedMesh, Vector3 } from 'three';
import { frameAction } from '../src/scene/actionFraming';
import { skinWeightFor } from '../src/scene/skinInfluences';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeProject } from '../shared/project-codec.mjs';
import { blankProject } from '../src/core/assets';
import { validateLibrary } from '../src/core/library';
import { clone, sample } from '../src/core/model';
import { runOperations } from '../src/agent/commands';
import { doorIds } from '../src/agent/doorMotion';
import { exportMotion } from '../src/agent/exportMotion';
import { loadAgentRig, runJob } from '../src/agent/headless';
import { keyControl } from '../src/agent/keys';
import { motionAudit } from '../src/agent/motionAudit';
import { physicalSettings } from '../src/agent/physicalModel';
import type { Clip, PoseSampler } from '../src/agent/poseSampler';
import { fixMotion } from '../src/agent/validation';

let sampler: PoseSampler, model: Uint8Array;
beforeAll(async () => {
  model = Uint8Array.from(await readFile('public/assets/manny.glb'));
  sampler = await loadAgentRig(model.slice().buffer);
});
async function example(name: 'door' | 'stairs') {
  const job = JSON.parse(await readFile('docs/agent/' + name + '.json', 'utf8'));
  const run = await runJob(sampler, job, undefined, undefined, true);
  expect(run.report.ok).toBe(true);
  const output = run.output!;
  const data = await decodeProject(output);
  const clip = validateLibrary(data).clips[0];
  const p = clip.project;
  for (const [id, asset] of Object.entries(p.props!)) {
    expect(data.characterAssets).toHaveProperty(asset!.asset);
    expect(p.tracks[id as keyof typeof p.tracks].following?.[0].target).toBe('world');
  }
  const physics = p.physicalModel!;
  const checked = motionAudit(sampler, clip, physics, true);
  expect(checked.ok).toBe(true);
  expect(checked.coverage.complete).toBe(true);
  expect(checked.dynamicSamples).toBe(p.end * physics.substeps! - 1);
  expect(checked.effortSamples).toBe(checked.dynamicSamples);
  expect(run.report.results.at(-1)).toMatchObject({
    physics: {
      coverage: checked.coverage,
      ...(name === 'stairs' ? { staircase: checked.staircase } : { door: checked.door }),
    },
  });
  const cameraTrack = clone(p.tracks.camera);
  for (const aspect of [0.58, 1.35, 16 / 9]) {
    const camera = new PerspectiveCamera(36, aspect, 0.01, 100);
    const orbit = { target: new Vector3(), minDistance: 0.3, maxDistance: 8 };
    expect(frameAction(p, camera, orbit)).toBe(true);
    camera.lookAt(orbit.target);
    camera.updateMatrixWorld(true);
    expect(camera.position.z).toBeLessThan(orbit.target.z);
    for (const at of [0, p.end / 2, p.end]) {
      sampler.solve(clip, at);
      for (const id of ['head', 'foot_l', 'foot_r', 'hand_l', 'hand_r']) {
        const pt = sampler.rig.position(id).project(camera);
        expect(Math.max(Math.abs(pt.x), Math.abs(pt.y))).toBeLessThan(0.96);
      }
    }
  }
  expect(p.tracks.camera).toEqual(cameraTrack);
  return { clip, physics, checked, output };
}

it('leaves ordinary document cameras and orbit bounds alone', () => {
  const camera = new PerspectiveCamera(36, 1.5, 0.01, 100);
  const orbit = { target: new Vector3(1, 0, 0), minDistance: 0.3, maxDistance: 8 };
  camera.position.set(2, 1, 3);
  const before = camera.clone();
  const project = blankProject(sampler.rig.restControls);
  for (const p of [null, project]) {
    expect(frameAction(p, camera, orbit)).toBe(false);
    expect(camera.position).toEqual(before.position);
    expect(camera.quaternion.toArray()).toEqual(before.quaternion.toArray());
    expect(orbit.target.toArray()).toEqual([1, 0, 0]);
    expect(orbit.maxDistance).toBe(8);
  }
});

describe('checked moving grip on an articulated door', () => {
  let take: Awaited<ReturnType<typeof example>>;
  beforeAll(async () => {
    take = await example('door');
  }, 120000);
  it('recovers lever, latch, load, timed release and support from the reopened clip', () => {
    const { checked } = take;
    const q = checked.door!;
    const samples = checked.samples!;
    expect(q).toMatchObject({ touch: 23, unlock: 31, release: 45, side: 'r', finalAngleDeg: 84 });
    expect(q.peakHandErrorMm.value).toBeLessThan(0.3);
    expect(q.peakSkinPenetrationMm.value).toBeLessThan(1);
    expect(q.peakGripGapMm.value).toBeLessThan(1);
    expect(q.peakPlacementErrorMm.value).toBeLessThan(0.3);
    expect(checked.additionalFingerSamples).toBeGreaterThan(0);
    expect(q.contactSamples).toBeGreaterThan((q.release - q.touch) * 3);
    const peak = samples[3 * q.peakPushN.frame];
    expect(peak.loads).toHaveLength(1);
    expect(peak.loads[0].body).toBe('hand_r');
    expect(peak.loads[0].forceN).toEqual(peak.door!.reactionN);
    expect(peak.door!.pushN).toBeGreaterThan(50);
    expect(peak.dynamics!.distribution?.status).toBe('solved');
    expect(samples[3 * q.unlock].door).toMatchObject({ latchDeg: 22, angleDeg: 0 });
    expect(samples[3 * q.release].door).toMatchObject({ pushN: 0, downN: 0 });
    expect(samples[3 * q.release + 1].loads).toHaveLength(0);
    expect(samples[3 * q.release + 1].door!.angleDeg).toBeGreaterThan(q.releaseAngleDeg);
    expect(samples.at(-1)!.door!.speedRadS).toBe(0);
    const unforced = motionAudit(sampler, take.clip, { ...take.physics, door: undefined }, true);
    const other = unforced.samples![3 * q.peakPushN.frame].dynamics!;
    const delta = new Vector3(...peak.dynamics!.requiredFloorN).sub(
      new Vector3(...other.requiredFloorN),
    );
    expect(delta.add(new Vector3(...peak.loads[0].forceN)).length()).toBeLessThan(0.00001);
    expect(peak.dynamics!.jointLoads!.upperarm_r).not.toEqual(other.jointLoads!.upperarm_r);
    expect(peak.dynamics!.jointLoads!.upperarm_l).toEqual(other.jointLoads!.upperarm_l);
  }, 60000);
  it('reaches without a false start and eases off the lever without a wrist snap', () => {
    const { clip, checked } = take;
    const hz = clip.project.fps * 3;
    const wrist = Array.from({ length: clip.project.end * 3 + 1 }, (_, i) => {
      sampler.solve(clip, i / 3);
      return sampler.rig.position('hand_r');
    });
    let retreat = 0,
      peak = 0;
    for (let i = 1; i < wrist.length - 1; i++) {
      if (i / 3 < checked.door!.touch) retreat += Math.max(0, wrist[i - 1].z - wrist[i].z);
      if (
        i / 3 < checked.door!.touch ||
        (i / 3 > checked.door!.release && i / 3 <= checked.door!.release + 21)
      ) {
        const acc = wrist[i + 1]
          .clone()
          .add(wrist[i - 1])
          .addScaledVector(wrist[i], -2);
        peak = Math.max(peak, acc.length() * hz * hz);
      }
    }
    expect(retreat).toBeLessThan(0.004);
    expect(peak).toBeLessThan(21);
  });
  it('corrects edited grip and wrist keys while preserving the approach, support and prop', () => {
    const copy = clone(take.clip);
    const p = copy.project;
    keyControl(p, 'hand_r', 31, { grip: [0, 0, 0, 0, 0] });
    const wrist = new Quaternion(...sample(p.tracks.wrist_r, 42).q);
    keyControl(p, 'wrist_r', 42, {
      q: wrist.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.19)).toArray(),
    });
    const fix = fixMotion(sampler, copy);
    expect(fix.before.failures).toContainEqual(
      expect.objectContaining({
        rule: 'doorGrip',
        side: 'right',
        frame: 31,
        control: 'hand_r',
        other: doorIds.handle,
        unit: 'mm',
      }),
    );
    expect(fix.before.failures).toContainEqual(
      expect.objectContaining({
        rule: 'handSlip',
        side: 'right',
        frame: 42,
        other: doorIds.handle,
        unit: 'mm',
      }),
    );
    expect(fix.before.failures).toContainEqual(
      expect.objectContaining({ rule: 'leverPenetration', control: 'hand_r' }),
    );
    expect(fix.ok).toBe(true);
    expect(fix.after.physics!.coverage.complete).toBe(true);
    expect(fix.changes).toMatchObject([
      { id: 'hand_r', frames: [31] },
      { id: 'wrist_r', frames: [42] },
    ]);
    for (const id of [
      'root',
      'hips',
      'foot_r',
      'foot_l',
      'upperarm_r',
      ...Object.values(doorIds),
    ] as const)
      expect(p.tracks[id]).toEqual(take.clip.project.tracks[id]);
    expect(sample(p.tracks.hand_r, 12)).toEqual(sample(take.clip.project.tracks.hand_r, 12));
    expect(p.physicalModel).toEqual(take.physics);
  }, 90000);
  it('does not conceal a displaced prop by adjusting the body and rejects a fabricated hand offset', () => {
    const copy = clone(take.clip);
    const p = copy.project;
    p.props![doorIds.handle]!.offset[1] = 0.012;
    const saved = clone(p);
    const fix = fixMotion(sampler, copy);
    expect(fix.ok).toBe(false);
    expect(fix.after.failures).toContainEqual(
      expect.objectContaining({ rule: 'doorPlacement', bone: doorIds.handle, limit: 1 }),
    );
    expect(fix.changes).toEqual([]);
    expect(p).toEqual(saved);
    const settings = clone(take.physics);
    settings.contacts!.find((c) => c.relativeTo === doorIds.handle)!.offset = [0, 0, 0];
    expect(() => physicalSettings(sampler, take.clip, settings)).toThrow(/matching material grip/);
  }, 60000);
  it('exports the moving panel and lever with independently reloaded transforms', async () => {
    const out = await exportMotion(take.output, model, 'glb', undefined, 2, true, 'replay');
    expect(out.report).toMatchObject({
      ok: true,
      props: Object.values(doorIds),
      verification: { samples: 529 },
      door: { side: 'r', finalAngleDeg: 84 },
      forces: { complete: true },
    });
  }, 90000);
  it('shortens a fast wide swing and clears the moving lever at the low height limit', async () => {
    const { report } = await runJob(sampler, {
      create: { name: 'Quick release', fps: 30, end: 120 },
      operations: [
        { op: 'rules', physics: { substeps: 3 } },
        {
          op: 'door',
          side: 'l',
          widthM: 1.08,
          openDeg: 94,
          dampingPerS: 1.18,
          handleHeightM: 0.99,
        },
      ],
    });
    const result = report.results.at(-1)!;
    expect(result).toMatchObject({
      physics: { coverage: { complete: true }, door: { side: 'l', finalAngleDeg: 94 } },
    });
    const door = (
      result as { physics: { door: { unlock: number; release: number; releaseHandleMps: number } } }
    ).physics.door;
    expect(door.release - door.unlock).toBeLessThan(Math.round(120 * 0.106));
    expect(door.releaseHandleMps).toBeGreaterThan(1.9);
    expect(report.ok).toBe(true);
  }, 120000);
  it('solves a left-hand narrow door at a slower clock on a raised floor', async () => {
    const { report } = await runJob(sampler, {
      create: { name: 'Left passage', fps: 30, end: 154 },
      operations: [
        { op: 'rules', physics: { floorY: 0.23, substeps: 2 } },
        { op: 'door', side: 'l', widthM: 0.9, openDeg: 76 },
      ],
    });
    expect(report).toMatchObject({ ok: true, checked: 'clip' });
    expect(report.results.at(-1)).toMatchObject({
      physics: { coverage: { complete: true }, door: { side: 'l', finalAngleDeg: 76 } },
    });
  }, 120000);
});

describe('non-coplanar foot contacts', () => {
  let take: Awaited<ReturnType<typeof example>>;
  beforeAll(async () => {
    take = await example('stairs');
  }, 120000);
  it('lands on five real treads, clears the nosings, raises the mass and joins the feet', () => {
    const { checked } = take;
    const q = checked.staircase!;
    expect(q.steps.map((s) => s.tread)).toEqual([1, 2, 3, 4, 5, 5]);
    expect(q.steps.map((s) => s.side)).toEqual(['l', 'r', 'l', 'r', 'l', 'r']);
    expect(q.comRiseM).toBeCloseTo(0.875, 2);
    expect(q.potentialGainJ).toBeCloseTo(checked.totalKg * 9.81 * 0.875, 0);
    expect(checked.additionalSoleSamples).toBeGreaterThan(0);
    for (const step of q.steps) {
      expect(step.heightM).toBeCloseTo(step.tread * 0.175, 5);
      expect(step.edges.some((e) => e.tread === step.tread && e.clearanceMm > 5)).toBe(true);
      expect(step.missingForceSamples).toBe(0);
      expect(step.peakLoad!.bodyWeights).toBeGreaterThan(0.2);
      expect(step.swingKneeDeg.value).toBeGreaterThan(step.landingKneeDeg);
    }
    const both = checked.samples!.filter((q) => new Set(q.support.map((pt) => pt[1])).size === 2);
    expect(both.length).toBeGreaterThan(4);
    for (const sample of both) {
      const w = sample.dynamics!;
      expect(w.distribution!.status).toBe('solved');
      const feet = w.distribution!.feet;
      const load = feet.reduce((a, v) => a + v.forceN[1], 0);
      const z = feet.reduce((a, v) => a + (v.forceN[1] * v.cop[1]) / load, 0);
      expect(w.cop![1]).toBeCloseTo(z, 5);
      expect(w.wrenchPlanePoint).toBeDefined();
    }
    const final = checked.samples!.at(-1)!;
    expect(final.contacts).toHaveLength(2);
    for (const c of final.contacts) expect(c.point[1]).toBeCloseTo(0.875, 4);
  });
  it('rejects a displaced staircase, a sunken shoe between display frames and a contact on empty air', () => {
    const copy = clone(take.clip);
    const p = copy.project;
    const q = take.checked.staircase!;
    const step = q.steps[0];
    const at = Math.ceil(step.edges[0].frame) + 0.375;
    const foot = sample(p.tracks.foot_l, at);
    foot.p[1] -= 0.115;
    keyControl(p, 'foot_l', at, { p: foot.p });
    p.props![q.prop]!.offset[0] = 0.021;
    const checked = motionAudit(sampler, copy, take.physics);
    expect(checked.ok).toBe(false);
    expect(checked.failures).toContainEqual(
      expect.objectContaining({
        rule: 'obstaclePlacement',
        bone: q.prop,
        measured: 21,
        other: 'obstacle:stairs',
      }),
    );
    expect(
      checked.failures.some(
        (f) =>
          f.rule === 'obstacleClearance' &&
          f.bone === 'foot_l' &&
          f.other === 'obstacle:tread-1' &&
          f.measured < -20 &&
          f.from <= at &&
          f.to >= at,
      ),
    ).toBe(true);
    const bad = clone(take.physics);
    bad.contacts!.find((c) => c.target![1] > 0.1)!.target![0] = 1;
    expect(() => physicalSettings(sampler, take.clip, bad)).toThrow(/actual tread/);
  }, 60000);
  it('keeps the visible bent shoe on the loaded step through toe-off', () => {
    const { rig } = sampler;
    const { checked, clip } = take;
    const flight = checked.staircase!;
    const previous = { l: 0, r: 0 };
    const verts: { l: [SkinnedMesh, number][]; r: [SkinnedMesh, number][] } = { l: [], r: [] };
    rig.root.traverse((mesh) => {
      if (!(mesh instanceof SkinnedMesh)) return;
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
        for (const side of ['l', 'r'] as const)
          if (skinWeightFor(mesh, i, (n) => n === 'foot_' + side || n === 'ball_' + side) > 0.28)
            verts[side].push([mesh, i]);
      }
    });
    const v = new Vector3();
    for (const { side, lift, heightM } of flight.steps) {
      expect(verts[side].length).toBeGreaterThan(500);
      for (let i = -16; i <= 0; i++) {
        sampler.solve(clip, lift + i / 4);
        rig.root.updateMatrixWorld(true);
        let bottom = Infinity;
        for (const [mesh, j] of verts[side])
          bottom = Math.min(bottom, mesh.getVertexPosition(j, v).applyMatrix4(mesh.matrixWorld).y);
        expect(Math.abs(bottom - previous[side])).toBeLessThan(0.00021);
      }
      previous[side] = heightM;
    }
  });
  it('recovers an isolated subframe dip without rewriting footfalls, timing, or balance', () => {
    const copy = clone(take.clip);
    const p = copy.project;
    const step = take.checked.staircase!.steps[0];
    const at = Math.ceil(step.edges[0].frame) + 0.375;
    const foot = sample(p.tracks.foot_l, at);
    const original = foot.p[1];
    foot.p[1] -= 0.115;
    keyControl(p, 'foot_l', at, { p: foot.p });
    const saved = clone(p);
    const repair = fixMotion(sampler, copy);
    expect(repair.before.failures).toContainEqual(
      expect.objectContaining({
        rule: 'obstacleClearance',
        bone: 'foot_l',
        other: 'obstacle:tread-1',
      }),
    );
    expect(repair.changes).toMatchObject([{ id: 'foot_l', frames: [at], raiseMm: 115 }]);
    expect(repair.ok && repair.after.physics!.coverage.complete).toBe(true);
    expect(sample(p.tracks.foot_l, at).p[1]).toBeCloseTo(original, 6);
    saved.tracks.foot_l.curves!.py!.keys.find((k) => k.frame === at)!.value = 100 * original;
    expect(p).toEqual(saved);
    const planted = clone(take.clip);
    const ankle = sample(planted.project.tracks.foot_l, step.land + 1);
    ankle.p[1] -= 0.035;
    keyControl(planted.project, 'foot_l', step.land + 1, { p: ankle.p });
    const frozen = clone(planted.project.tracks.foot_l);
    const blocked = fixMotion(sampler, planted);
    expect(blocked.ok).toBe(false);
    expect(blocked.changes).toEqual([]);
    expect(planted.project.tracks.foot_l).toEqual(frozen);
  }, 60000);
  it('keeps the staircase in the portable GLB once the actor has moved', async () => {
    const out = await exportMotion(take.output, model, 'glb', undefined, 2, true);
    expect(out.report).toMatchObject({
      ok: true,
      props: ['prop:staircase'],
      verification: { samples: 291 },
      staircase: { count: 5 },
      forces: { complete: true },
    });
  }, 90000);
});

it('protects existing keys, invalid inputs and incompatible clocks without mutating the source', () => {
  const clip: Clip = {
    project: { ...blankProject(sampler.rig.restControls), fps: 30, end: 132 },
    frame: 0,
    drafts: {},
  };
  for (const op of [
    { op: 'door', side: 'x' },
    { op: 'door', massKg: 0 },
    { op: 'door', widthM: 9 },
    { op: 'door', latchDeg: 80 },
    { op: 'stairs', steps: 2.5 },
    { op: 'stairs', steps: 5, runM: -1 },
    { op: 'stairs', steps: 5, riseM: 0.6 },
    { op: 'stairs', steps: 15 },
  ])
    expect(() => runOperations(clip, sampler, [op])).toThrow();
  keyControl(clip.project, 'hips', 10, { p: [0.1, 0.04, 0] });
  const saved = clone(clip);
  for (const op of [{ op: 'door' }, { op: 'stairs', steps: 5 }]) {
    expect(() => runOperations(clip, sampler, [op])).toThrow();
    expect(clip).toEqual(saved);
  }
});

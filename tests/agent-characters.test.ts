import { readFile } from 'node:fs/promises';
import {
  AnimationMixer,
  LoopOnce,
  Quaternion,
  Vector3,
  SkinnedMesh,
  MeshStandardMaterial,
} from 'three';
import { beforeAll, describe, it, expect, vi } from 'vitest';
import { readGlb } from '../src/core/fbx/gltf';
import { characterInput, exportMotion } from '../src/agent/exportMotion';
import { reviewActor } from '../src/agent/reviewActor';
import { parseBody, loadAgentRig, runJob } from '../src/agent/headless';
import { pivotStep } from '../src/agent/actorFoot';
import { surfaceSeparation } from '../src/agent/actorSurface';
import { actorAudit } from '../src/agent/actorAudit';
import { actorMotion } from '../src/agent/actorMotion';
import { actorLimits } from '../src/agent/actorLimits';
import { decodeProject } from '../shared/project-codec.mjs';
import { validateLibrary } from '../src/core/library';

const modelBytes = (name: string) => readFile('public/assets/' + name);
const actor = (name: string) => characterInput(name, modelBytes);
let model: Uint8Array;
let source: Uint8Array;
let standing: Uint8Array;
let corner: Uint8Array;
beforeAll(async () => {
  model = await modelBytes('manny.glb');
  const sampler = await loadAgentRig(new Uint8Array(model).buffer);
  const make = async (job: unknown) => {
    const { output, report } = await runJob(sampler, job, undefined, undefined, true);
    expect(report.ok).toBe(true);
    return output!;
  };
  // Long stride, leading right. The end and beginning share one stance.
  source = await make({
    create: { name: 'One stride', fps: 30, end: 33 },
    operations: [
      { op: 'rules', physics: { substeps: 4 } },
      {
        op: 'walk',
        drive: 'overground',
        steps: 2,
        distance: 1.43,
        cycle: true,
        lead: 'r',
        rhythm: {
          footPlacement: 1,
          startFromRest: 0,
          footRoll: 1,
          trunkFollow: 1,
          transfer: 1,
          stanceFit: 1,
          wristTravelM: 0.28,
          seed: 179,
          variation: 0.7,
          favor: 'l',
        },
      },
    ],
  });
  standing = await make({
    create: { name: 'Without steps', fps: 30, end: 6 },
    operations: [{ op: 'rules', physics: { substeps: 2 } }],
  });
  const job = JSON.parse(await readFile('docs/agent/corner.json', 'utf8'));
  job.operations = job.operations.filter(
    (o: { op: string }) => o.op === 'rules' || o.op === 'walk',
  );
  corner = await make(job);
}, 60000);

describe('Fitting a checked walk to the bundled characters', () => {
  it('only loads named project assets', async () => {
    const read = vi.fn(modelBytes);
    await expect(characterInput(undefined, read)).resolves.toBeUndefined();
    await expect(characterInput('../private', read)).rejects.toThrow(/male or female/);
    expect(read).not.toHaveBeenCalled();
    expect((await characterInput('male', read))?.character).toBe('male');
    expect(read).toHaveBeenCalledWith('example-fantasy-male.glb');
  });
  it.each(['male', 'female'])(
    'checks all imported keys and in-between contacts for %s',
    async (id) => {
      const asset = (await actor(id))!;
      const before = source.slice();
      const original = readGlb(asset.bytes);
      const result = await exportMotion(
        source,
        model,
        'glb',
        undefined,
        undefined,
        false,
        undefined,
        asset,
      );
      expect(result.report).toMatchObject({
        ok: true,
        rateHz: 120,
        bones: 68,
        samples: 133,
        verification: { samples: 133 },
        authoringRig: { bones: 89, forces: { complete: true } },
        character: {
          id,
          ok: true,
          forces: 'authoringRigOnly',
          rateHz: 240,
          samples: 265,
          bones: 68,
          mapping: { ball_l: id === 'male' ? 'RigLToe11' : 'RigLToes1' },
          boneChecks: {
            bones: 68,
            enabled: 68,
            helpers: 15,
            samples: 265,
            peakBends: {
              knee_l: { measuredDeg: expect.any(Number) },
              elbow_r: { measuredDeg: expect.any(Number) },
            },
          },
          failures: [],
        },
      });
      if (!('character' in result.report) || !result.report.character)
        throw Error('Missing character report');
      const fit = result.report.character;
      expect(fit.boots.closestMm).toBeGreaterThan(10);
      expect(fit.peaks.handClearance.measured).toBeGreaterThan(6);
      if (id === 'male') expect(fit.shoulderAdjustmentDeg).toEqual({ l: 0, r: 0 });
      else {
        expect(fit.shoulderAdjustmentDeg.l).toBeGreaterThan(0);
        expect(fit.shoulderAdjustmentDeg.r).toBeGreaterThan(0);
      }
      expect(fit.peaks.penetration.measured).toBeLessThan(0.5);
      expect(fit.peaks.slip.measured).toBeLessThan(3);
      expect(fit.peaks.seam.measured).toBeLessThan(0.01);
      expect(fit.peaks.rotationSeam.measured).toBeLessThan(0.01);
      expect(fit.peaks.velocitySeam.measured).toBeLessThan(0.4);
      expect(result.report.loopTravel).toEqual(fit.rootTravelM);
      expect(fit.rootTravelM[2]).toBeCloseTo(1.43 * fit.travelScale, 4);
      expect(Buffer.compare(before, source)).toBe(0);
      const baked = readGlb(result.output!);
      expect(baked.json.skins).toEqual(original.json.skins);
      expect(baked.json.meshes).toEqual(original.json.meshes);
      expect(baked.json.nodes!.filter((n) => n.skin !== undefined)).toHaveLength(6);
      expect(baked.json.nodes!.at(-1)?.name).toBe('PoseRoot');
      expect(baked.json.animations?.[0].channels).toHaveLength(3 * 69);
      const parsed = await parseBody(new Uint8Array(result.output!).buffer);
      // Headless loading deliberately leaves the images undecoded.
      expect(() => reviewActor(parsed, fit, 33, 30)).toThrow(/colour map/);
      parsed.scene.traverse((o) => {
        if (
          o instanceof SkinnedMesh &&
          o.material instanceof MeshStandardMaterial &&
          o.material.map
        )
          o.material.map.image = { width: 1, height: 1 };
      });
      const view = reviewActor(parsed, fit, 33, 30);
      const start = view.position('root');
      view.seek(10.25);
      const sample = view.position('pelvis');
      view.seek(33);
      expect(view.position('root').sub(start).z).toBeCloseTo(fit.rootTravelM[2], 5);
      view.seek(0);
      expect(view.position('root').distanceTo(start)).toBeLessThan(1e-6);
      view.seek(10.25);
      expect(view.position('pelvis').distanceTo(sample)).toBeLessThan(1e-6);
      expect(view.contactMarks(result.report.floorY!).length).toBeGreaterThan(0);
      const bounds: Vector3[] = [];
      view.bounds('feet', (p) => bounds.push(p));
      expect(bounds).toHaveLength(8);
      expect(Math.min(...bounds.map((p) => p.y))).toBeCloseTo(result.report.floorY!, 3);
      expect(
        Buffer.compare(
          original.buffers[0],
          baked.buffers[0].subarray(0, original.buffers[0].length),
        ),
      ).toBe(0);
    },
    45000,
  );
  it('detects a hand passing into the trousers only between two baked keys', async () => {
    const example = (await actor('female'))!;
    const result = await exportMotion(
      source,
      model,
      'glb',
      undefined,
      undefined,
      true,
      undefined,
      example,
    );
    const imported = await parseBody(new Uint8Array(result.output!).buffer);
    const sampler = await loadAgentRig(new Uint8Array(model).buffer);
    const clip = validateLibrary(await decodeProject(source)).clips[0];
    const motion = await actorMotion(sampler, clip, example, 4);
    try {
      const mix = new AnimationMixer(imported.scene);
      const action = mix.clipAction(imported.animations[0]).setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      const checker = actorAudit(motion);
      checker.attach(imported.scene);
      const arm = imported.scene.getObjectByName(motion.body.mapping.upperarm_l)!;
      for (let i = 0; i < motion.centers.length - 0.5; i += 0.5) {
        mix.setTime(i / motion.hz);
        imported.scene.updateMatrixWorld(true);
        if (i === 100.5) {
          // Undo the fit just as the left hand passes the thigh.
          const axis = new Vector3(0, 0, 1).applyQuaternion(
            arm.parent!.getWorldQuaternion(new Quaternion()).invert(),
          );
          arm.quaternion.premultiply(
            new Quaternion().setFromAxisAngle(
              axis,
              (-motion.shoulderAdjustmentDeg.l * Math.PI) / 180,
            ),
          );
          arm.updateMatrixWorld(true);
        }
        checker.observe(i);
      }
      const check = checker.finish();
      expect(check.ok).toBe(false);
      expect(check.failures).toMatchObject([
        {
          kind: 'character',
          rule: 'handClearance',
          side: 'left',
          bone: 'RigLPalm',
          frame: 25.125,
          direction: 'below',
          unit: 'mm',
          measured: 0,
          remedy: expect.stringMatching(/fingers/),
        },
      ]);
    } finally {
      motion.body.target.dispose();
    }
  }, 45000);
  it('withholds both target knees when the original walk passes a narrower agent rule', async () => {
    const sampler = await loadAgentRig(new Uint8Array(model).buffer);
    const { report, output } = await runJob(
      sampler,
      {
        operations: [
          { op: 'rules', set: { knee_l: { maxDeg: 64 }, knee_r: { maxDeg: 64 } } },
          { op: 'audit' },
        ],
      },
      source,
      undefined,
      true,
    );
    expect(report.ok).toBe(true);
    const result = await exportMotion(
      output!,
      model,
      'glb',
      undefined,
      undefined,
      true,
      undefined,
      await actor('male'),
    );
    expect(result.output).toBeUndefined();
    expect(result.report).toMatchObject({
      ok: false,
      forces: { complete: true },
      character: { ok: false, boneChecks: { enabled: 68 } },
      failures: expect.arrayContaining([
        expect.objectContaining({
          kind: 'character',
          rule: 'maxBend',
          side: 'left',
          joint: 'knee',
          bone: 'RigLCalf',
          slot: 'calf_l',
          measuredDeg: expect.any(Number),
          limitDeg: 64,
          frame: 23.5,
        }),
        expect.objectContaining({
          kind: 'character',
          rule: 'maxBend',
          side: 'right',
          joint: 'knee',
          bone: 'RigRCalf',
          slot: 'calf_r',
          measuredDeg: expect.any(Number),
          limitDeg: 64,
          frame: 6.75,
        }),
      ]),
    });
  }, 45000);
  it('finds target-only wrist, finger, spine and end-site faults at an interpolated sample', async () => {
    const sampler = await loadAgentRig(new Uint8Array(model).buffer);
    const library = validateLibrary(await decodeProject(source));
    const clip = library.clips[0];
    const motion = await actorMotion(sampler, clip, (await actor('female'))!, 4);
    const { target, mapping } = motion.body;
    try {
      motion.display(32);
      const detector = actorLimits(motion, target.bones);
      detector.observe(32);
      expect(detector.finish().failures).toEqual([]);
      for (const slot of ['hand_l', 'hand_r', 'spine_03', 'middle_02_l'])
        target.bones.get(mapping[slot])!.rotateX(Math.PI * 0.92);
      target.bones.get('RigRFinger24')!.position.x += 2;
      target.root.updateMatrixWorld(true);
      detector.observe(32.5);
      const { failures, boneChecks } = detector.finish();
      expect(boneChecks.samples).toBe(2);
      expect(failures).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            bone: 'RigLPalm',
            side: 'left',
            joint: 'wrist',
            rule: 'maxTwistDeg',
          }),
          expect.objectContaining({
            bone: 'RigRPalm',
            side: 'right',
            joint: 'wrist',
            rule: 'maxTwistDeg',
          }),
          expect.objectContaining({ bone: 'RigSpine3', side: 'center', slot: 'spine_03' }),
          expect.objectContaining({ bone: 'RigLFinger32', side: 'left', slot: 'middle_02_l' }),
          expect.objectContaining({
            bone: 'RigRFinger24',
            side: 'right',
            rule: 'maxDriftMm',
            unit: 'mm',
          }),
        ]),
      );
      for (const f of failures) {
        expect(f.frame).toBe(8.125);
        expect(f.measured).toBeGreaterThan(f.limit);
        expect(f.remedy.length).toBeGreaterThan(0);
      }
    } finally {
      target.dispose();
    }
  }, 30000);
  it('does not release a lower-rate export with a toe speed jump across the seam', async () => {
    const asset = await actor('male');
    const coarse = await exportMotion(source, model, 'glb', undefined, 2, true, undefined, asset);
    expect(coarse.output).toBeUndefined();
    expect(coarse.report).toMatchObject({
      ok: false,
      forces: { complete: true },
      character: { ok: false, samples: 133 },
      failures: expect.arrayContaining([
        expect.objectContaining({
          rule: 'velocitySeam',
          joint: 'RigLToe12',
          side: 'left',
          frame: 33,
          measured: expect.any(Number),
          limit: 0.4,
          unit: 'm/s',
          direction: 'above',
        }),
      ]),
    });
    const checked = await exportMotion(source, model, 'glb', undefined, 2, true, 'film', asset);
    expect(checked.report).toMatchObject({
      ok: true,
      displayStride: 2,
      samples: 133,
      rateHz: 120,
      character: { ok: true },
    });
  }, 45000);
  it('keeps the knee out of full extension before landing on the bend', async () => {
    const asset = await actor('female');
    const result = await exportMotion(
      corner,
      model,
      'glb',
      undefined,
      undefined,
      false,
      undefined,
      asset,
    );
    expect(result.report).toMatchObject({
      ok: true,
      forces: { sampleHz: 60, complete: true },
      rateHz: 120,
      character: { ok: true },
    });
    if (!('character' in result.report) || !result.report.character)
      throw Error('Missing character report');
    const fit = result.report.character;
    expect(fit.minimumBendDeg.l).toBeGreaterThan(4);
    expect(fit.peaks.kneeAcceleration.measured).toBeLessThan(90);
    expect(fit.peaks.slip.measured).toBeLessThan(4);
  }, 60000);
  it('rejects unsupported input instead of dropping motion or replacing an outfit', async () => {
    const asset = await actor('male');
    await expect(
      exportMotion(source, model, 'fbx', undefined, 2, true, undefined, asset),
    ).rejects.toThrow(/GLB/);
    await expect(
      exportMotion(standing, model, 'glb', undefined, 2, true, undefined, asset),
    ).rejects.toThrow(/unloaded overground/);
  });
  it('uses matching material points and separates soles at different heights', () => {
    const heel = new Vector3(0, -0.1, 0),
      front = new Vector3(0, -0.075, 0.18);
    const after = heel.clone().add(new Vector3(0.02, 0.005, -0.03));
    const a = { skin: [heel, front], low: heel.y },
      b = { skin: [after, front], low: after.y };
    expect(pivotStep(a, b).distanceTo(heel.clone().sub(after))).toBeLessThan(1e-9);
    const left = [new Vector3(-0.1, 0, 0), new Vector3(0.1, 0, 0)];
    const right = left.map((v) => v.clone().setY(0.02));
    expect(surfaceSeparation(left, right)).toBeCloseTo(0.02);
    expect(surfaceSeparation(left, left)).toBe(0);
  });
});

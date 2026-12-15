import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { runOperations, type Operation } from '../src/agent/commands';
import { loadAgentRig } from '../src/agent/headless';
import { effectiveLimits, inspectBone } from '../src/agent/physics';
import { type Clip, type PoseSampler } from '../src/agent/poseSampler';
import { validateMotion } from '../src/agent/validation';
import { blankProject } from '../src/core/assets';
import { clone, sample, validateProject, type V3 } from '../src/core/model';
import { trackFrames } from '../src/core/timelineKeys';

let sampler: PoseSampler;
beforeAll(async () => {
  const bytes = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
});

function fresh(): Clip {
  const project = blankProject(sampler.rig.restControls);
  project.end = 6;
  return { project, frame: 0, drafts: {} };
}
function run(clip: Clip, ...ops: Operation[]) {
  return runOperations(clip, sampler, ops);
}

describe('motion limits on the full authoring skeleton', () => {
  it('exercises a violation and repair for every driven bone and catches drift on every helper', () => {
    const clip = fresh(),
      rig = sampler.rig;
    const limits = effectiveLimits(rig, clip.project);
    expect(Object.keys(limits)).toEqual([...rig.bones.keys()]);
    expect(validateMotion(sampler, clip, 0)).toMatchObject({ ok: true, bonesChecked: 89 });
    const helpers = [];
    for (const [name, limit] of Object.entries(limits)) {
      sampler.solve(clip, 0);
      const { control, failures } = inspectBone(rig, clip.project, 0, name, limit);
      expect(failures, name).toEqual([]);
      expect(limit.enabled, name).toBe(true);
      if (!control) {
        helpers.push(name);
        const helper = rig.bones.get(name)!;
        helper.rotateY(1.5);
        helper.updateMatrixWorld(true);
        expect(inspectBone(rig, clip.project, 0, name, limit).failures, name).toMatchObject([
          { bone: name, mode: 'derived', rule: 'maxDeviationDeg', control: null },
        ]);
        sampler.solve(clip, 0);
        helper.position.y += 0.02;
        helper.updateMatrixWorld(true);
        expect(inspectBone(rig, clip.project, 0, name, limit).failures, name).toMatchObject([
          {
            bone: name,
            rule: 'maxDriftMm',
            measuredMm: expect.any(Number),
            limitMm: expect.any(Number),
          },
        ]);
        continue;
      }
      const rotationDeg: V3 = name === 'root' ? [176, 0, 0] : [0, 176, 0];
      const result = run(
        clip,
        {
          op: 'key',
          frame: 0,
          controls: { [control]: { rotationDeg } },
        },
        { op: 'fix', frame: 0 },
      );
      expect(result.results[1], name).toMatchObject({
        before: {
          ok: false,
          failures: expect.arrayContaining([
            expect.objectContaining({
              frame: 0,
              bone: name,
              control,
              measuredDeg: expect.any(Number),
              limitDeg: expect.any(Number),
            }),
          ]),
        },
        after: { ok: true, bonesChecked: 89, failures: [] },
        blocked: [],
      });
    }
    expect(helpers).toHaveLength(9);
  }, 30000);

  it('allows root travel, heading and a closed fist and separates a twist from a bend', () => {
    const clip = fresh();
    const result = run(
      clip,
      {
        op: 'key',
        frame: 0,
        controls: {
          root: { p: [-7, 13, 1], rotationDeg: [0, 178, 0] },
          hand_l: { grip: [1, 1, 1, 1, 1] },
        },
      },
      { op: 'validate', frame: 0 },
      { op: 'key', frame: 3, controls: { wrist_r: { rotationDeg: [155, 0, 0] } } },
      { op: 'read', frame: 3, bones: ['hand_r'], controls: [] },
      { op: 'fix', frame: 3 },
    );
    expect(result.results[1]).toMatchObject({ ok: true });
    expect(result.results[3]).toMatchObject({
      bones: { hand_r: { control: 'wrist_r', metrics: { twistDeg: 155, swingDeg: 0 } } },
    });
    expect(result.results[4]).toMatchObject({
      ok: true,
      before: {
        failures: [
          {
            rule: 'maxTwistDeg',
            side: 'right',
            bone: 'hand_r',
            joint: 'wrist',
            frame: 3,
            measuredDeg: 155,
          },
        ],
      },
    });
    expect(sample(result.project.tracks.root, 0).p).toEqual([-7, 13, 1]);
    expect(result.project.tracks.hand_l.curves?.px).toBeUndefined();
    expect(result.project.tracks.hand_l.curves?.rx).toBeUndefined();
  });

  it('repairs a folded-back finger without changing its grip, and honours a sparse override and reset', () => {
    const clip = fresh();
    const result = run(
      clip,
      { op: 'rules', bones: { index_02_l: { minFlexDeg: 5 }, head: { maxTwistDeg: 25 } } },
      {
        op: 'key',
        frame: 2,
        controls: {
          index_02_l: { rotationDeg: [0, 0, -90] },
          hand_l: { grip: [0, 0.25, 0, 0, 0] },
          head: { rotationDeg: [55, 0, 0] },
        },
      },
      { op: 'fix', frame: 2 },
      { op: 'copyPose', from: 0, frame: 6 },
    );
    expect(result.results[2]).toMatchObject({
      ok: true,
      before: {
        failures: expect.arrayContaining([
          expect.objectContaining({ bone: 'index_02_l', rule: 'minFlexDeg', limitDeg: 5 }),
          expect.objectContaining({
            bone: 'head',
            side: 'center',
            rule: 'maxTwistDeg',
            limitDeg: 25,
          }),
        ]),
      },
    });
    expect(sample(result.project.tracks.hand_l, 2).grip[1]).toBeCloseTo(0.25);
    expect(trackFrames(result.project.tracks.hand_l)).toEqual([0, 2, 6]);
    expect(result.project.tracks.hand_l.curves?.px).toBeUndefined();
    expect(result.project.tracks.hand_l.curves?.rx).toBeUndefined();
    const saved = validateProject(JSON.parse(JSON.stringify(result.project)));
    expect(saved.boneLimits).toEqual({ index_02_l: { minFlexDeg: 5 }, head: { maxTwistDeg: 25 } });
    const reset = run({ ...clip, project: saved }, { op: 'rules', reset: true });
    expect(reset.project.boneLimits).toBeUndefined();
  });

  it('measures length separately, recovers a collapsed segment and leaves a locked violation intact', () => {
    const clip = fresh();
    sampler.solve(clip, 0);
    const offset = sampler.rig.rest.get('lowerarm_l')!.p.clone().negate().toArray();
    const result = run(
      clip,
      { op: 'key', frame: 2, controls: { forearm_l: { p: offset } } },
      { op: 'fix', frame: 2 },
    );
    expect(result.results[1]).toMatchObject({
      before: {
        failures: expect.arrayContaining([
          expect.objectContaining({ rule: 'unmeasurable', bone: 'lowerarm_l', measuredDeg: null }),
          expect.objectContaining({
            rule: 'maxLengthChangePct',
            bone: 'lowerarm_l',
            measuredPct: 100,
            limitPct: expect.any(Number),
          }),
        ]),
      },
      after: { ok: true },
      blocked: [],
    });
    const invalid = run(clip, {
      op: 'key',
      frame: 2,
      controls: { head: { rotationDeg: [110, 0, 0] } },
    });
    invalid.project.tracks.head.keyLock = true;
    const unchanged = clone(invalid.project);
    // Pose Studio's lock forbids insertion but permits edits to an existing key.
    const repair = run({ ...clip, project: invalid.project }, { op: 'fix', frame: 3 });
    expect(repair.results[0]).toMatchObject({
      ok: false,
      changes: [],
      blocked: [{ id: 'head', frame: 3, reason: expect.stringMatching(/locked/) }],
    });
    expect(repair.project).toEqual(unchanged);
    expect(run({ ...clip, project: invalid.project }, { op: 'fix', frame: 2 }).ok).toBe(true);
  });

  it('preserves mode, reach and unrelated hand channels during wrist repair in IK', () => {
    const clip = fresh();
    const matched = run(clip, { op: 'mode', frame: 0, limb: 'arm_l', mode: 'ik' });
    const initial = sample(matched.project.tracks.hand_l, 0);
    const q = new Quaternion(...initial.q)
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 2.7))
      .toArray();
    const repaired = run(
      { ...clip, project: matched.project },
      { op: 'key', frame: 3, controls: { hand_l: { q } } },
      { op: 'fix', frame: 3 },
    );
    expect(repaired.results[1]).toMatchObject({
      ok: true,
      changes: [{ bone: 'hand_l', mode: 'ik' }],
    });
    expect(repaired.project.limbModes).toEqual(matched.project.limbModes);
    expect(repaired.project.tracks.hand_l.curves?.ring).toEqual(
      matched.project.tracks.hand_l.curves?.ring,
    );
    const target = sample(repaired.project.tracks.hand_l, 3);
    expect(new Vector3(...target.p).distanceTo(new Vector3(...initial.p))).toBeLessThan(1e-5);
  });

  it('finds a translated joint with unchanged length and rotation in a moving parent space', () => {
    const clip = fresh();
    sampler.solve(clip, 0);
    const offset = sampler.rig.rest.get('head')!.p.clone().multiplyScalar(-2).toArray();
    const result = run(
      clip,
      {
        op: 'key',
        frame: 2,
        controls: { head: { p: offset }, root: { p: [6, 4, 2], rotationDeg: [0, 110, 0] } },
      },
      { op: 'fix', frame: 2 },
    );
    expect(result.results[1]).toMatchObject({
      ok: true,
      before: {
        failures: [{ kind: 'bone', bone: 'head', rule: 'maxOffsetDeg', measuredDeg: 180 }],
      },
    });
    expect(result.project.tracks.head.curves?.rx).toBeUndefined();
    expect(new Vector3(...sample(result.project.tracks.head, 2).p).length()).toBeLessThan(1e-6);
  });

  it('exports the complete solved motion in one operation without creating keys', () => {
    const clip = fresh();
    const result = run(clip, { op: 'sample', bones: 'all' });
    const data = result.results[0];
    if (data.op !== 'sample') throw Error('Missing sampled motion.');
    expect(result.edited).toBe(false);
    expect(data.frames).toHaveLength(7);
    for (const frame of data.frames) {
      expect(Object.keys(frame.bones)).toHaveLength(89);
      expect(frame.bones.head.q).toHaveLength(4);
      expect(frame.bones.pelvis.p).toHaveLength(3);
    }
  });

  it('rejects unknown and malformed motion envelopes before editing', () => {
    const clip = fresh();
    for (const bones of [
      { missing: { enabled: true } },
      { head: { maxSwingDeg: -1 } },
      { head: { maxTwistDeg: Infinity } },
      { head: { maxSwingDeg: '90' } },
      { hand_l: { typo: 40 } },
      { root: { maxSplayDeg: 20 } },
      { index_03_r: { minFlexDeg: 90, maxFlexDeg: 30 } },
      { ik_hand_r: { enabled: 1 } },
    ])
      expect(() => runOperations(clip, sampler, [{ op: 'rules', bones }])).toThrow(
        /operations\[0\]/,
      );
    expect(clip.project.boneLimits).toBeUndefined();
  });
});

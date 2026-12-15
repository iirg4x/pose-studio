import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { Clip, PoseSampler } from '../src/agent/poseSampler';
import type { validateMotion } from '../src/agent/validation';
import { blankProject } from '../src/core/assets';
import { clone, sample } from '../src/core/model';

let sampler: PoseSampler;
beforeAll(async () => {
  const b = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
});
const source = (end = 8, fps = 30): Clip => {
  const p = blankProject(sampler.rig.restControls);
  p.fps = fps;
  p.end = end;
  return { project: p, frame: 0, drafts: {} };
};
const run = (operations: unknown[], clip = source()) => runOperations(clip, sampler, operations);
const audit = { op: 'audit', trace: true };
const scene = (physics: unknown) => ({ op: 'rules', physics });
const feet = ['foot_l', 'foot_r'].map((effector) => ({ effector, from: 0, to: 8 }));
const ik = ['leg_l', 'leg_r'].map((limb) => ({ op: 'mode', limb, mode: 'ik', frame: 0 }));
const belt = {
  op: 'path',
  control: 'root',
  ease: 'linear',
  requireMm: 0.001,
  points: [
    { frame: 0, p: [0, 0, 0] },
    { frame: 8, p: [0.08, 0, 0] },
  ],
};
const move = (frame: number, p: number[]) => ({ op: 'key', frame, controls: { root: { p } } });
type Report = ReturnType<typeof validateMotion>;
const last = (r: { results: unknown[] }) => r.results.at(-1) as Report;
const metrics = (r: { results: unknown[] }) => last(r).physics!;
const example = async (name: string) =>
  JSON.parse(await readFile('docs/agent/' + name + '.json', 'utf8'));

describe('full-body inspection and contact intent', () => {
  it('keeps legacy projects opt-in and includes subframes in full checks only', () => {
    const clip = source(),
      old = clone(clip);
    const r = run([{ op: 'validate' }, audit], clip);
    expect(r.results[0]).not.toHaveProperty('physics');
    expect(r).toMatchObject({ ok: true, edited: false, checked: 'clip' });
    expect(last(r)).toMatchObject({
      bonesChecked: 89,
      framesChecked: 17,
      physics: { contacts: 'inferred', supportSamples: 15, flightSamples: 0 },
    });
    expect(metrics(r).samples?.at(0)?.dynamics).toBeNull();
    expect(metrics(r).samples?.[8].dynamics?.requiredFloorN[1]).toBeCloseTo(735.75, 4);
    expect(clip).toEqual(old);
    expect(r.project.physicalModel).toBeUndefined();
    const configured = run([
      scene({ massKg: 64, substeps: 3, tolerances: { gapMm: 3 } }),
      scene({ tolerances: { driftMm: 2 } }),
      { op: 'validate', frame: 2 },
      { op: 'validate' },
    ]);
    expect(configured.results[2]).not.toHaveProperty('physics');
    expect(configured.project.physicalModel).toEqual({
      massKg: 64,
      substeps: 3,
      tolerances: { gapMm: 3, driftMm: 2 },
    });
    expect(metrics(configured)).toMatchObject({
      sampleHz: 90,
      samplesChecked: 25,
      dynamicSamples: 23,
    });
  });
  it('measures the moving floor and moving hand reference in their own coordinate frames', () => {
    const contacts = [...feet, { effector: 'hand_l', from: 0, to: 8, relativeTo: 'pelvis' }];
    const traveling = run([belt, scene({ contacts, groundVelocity: [0.3, 0, 0] }), audit]);
    expect(traveling.ok).toBe(true);
    expect(metrics(traveling).peak.driftMm).toBeLessThan(0.001);
    expect(metrics(traveling).peak.friction).toBeLessThan(0.0001);
    expect(metrics(traveling).samples![12].contacts).toHaveLength(3);
    const locked = run([belt, scene({ contacts }), audit]);
    expect(locked.ok).toBe(false);
    expect(metrics(locked).failures).toHaveLength(2);
    expect(metrics(locked).failures[0]).toMatchObject({
      kind: 'physical',
      bone: 'foot_l',
      side: 'left',
      rule: 'footSlide',
      frame: 8,
      to: 8,
      unit: 'mm',
      measured: 80,
      limit: expect.any(Number),
      remedy: expect.any(String),
    });
  });
  it('keeps applied forces separate from carried mass and reports the interval of insufficient friction', () => {
    const r = run([scene({ contacts: feet, payloads: [{ body: 'hand_l', massKg: 4 }] }), audit]);
    expect(metrics(r).totalKg).toBe(79);
    expect(metrics(r).samples![6].com[0]).toBeGreaterThan(0.02);
    expect(metrics(r).samples![6].dynamics?.requiredFloorN[1]).toBeCloseTo(79 * 9.81, 4);
    const push = run([
      scene({
        contacts: feet,
        loads: [{ body: 'hand_l', from: 1, to: 6, forceN: [130, 0, 0] }],
        friction: 0.1,
      }),
      audit,
    ]);
    expect(metrics(push).failures).toContainEqual(
      expect.objectContaining({ rule: 'friction', from: 1, to: 6, unit: 'ratio' }),
    );
    expect(metrics(push).samples![6].dynamics?.requiredFloorN[0]).toBeCloseTo(-130, 5);
    expect(metrics(push).samples![13].loads).toHaveLength(0);
  });
  it('checks a calibrated shoulder load with a known lever arm and does not count the other arm', () => {
    const load = { body: 'hand_l', from: 0, to: 8, forceN: [0, -20, 0] };
    const r = run([audit, scene({ loads: [load], maxMomentNm: { upperarm_l: 7 } }), audit]);
    const original = (r.results[0] as Report).physics!.samples![2].dynamics!.jointLoads!;
    const applied = metrics(r).samples![2].dynamics!.jointLoads!;
    expect(applied.hand_l.momentNm).toEqual(original.hand_l.momentNm);
    expect(applied.upperarm_r).toEqual(original.upperarm_r);
    expect(applied.upperarm_l.forceN[1] - original.upperarm_l.forceN[1]).toBeCloseTo(20, 5);
    sampler.solve(source(), 0);
    const arm = sampler.rig.position('hand_l').sub(sampler.rig.position('upperarm_l'));
    expect(applied.upperarm_l.momentNm[0] - original.upperarm_l.momentNm[0]).toBeCloseTo(
      -20 * arm.z,
      5,
    );
    expect(applied.upperarm_l.momentNm[2] - original.upperarm_l.momentNm[2]).toBeCloseTo(
      20 * arm.x,
      5,
    );
    expect(metrics(r).failures).toMatchObject([
      { rule: 'jointMoment', side: 'left', joint: 'shoulder', unit: 'Nm', from: 0.5, to: 7.5 },
    ]);
    const carried = run([scene({ payloads: [{ body: 'hand_l', massKg: 20 / 9.81 }] }), audit]);
    expect(metrics(carried).samples![2].dynamics!.jointLoads!.upperarm_l).toEqual(
      applied.upperarm_l,
    );
  });
  it('catches impossible hovering, a missed plant and unsampled flight even with valid joint angles', () => {
    const lift = move(0, [0, 0.1, 0]);
    const r = run([lift, { op: 'validate' }, audit]);
    expect(r.results[1]).toMatchObject({ ok: true });
    expect(metrics(r).failures).toContainEqual(
      expect.objectContaining({ rule: 'flight', measured: 9.81, unit: 'm/s²' }),
    );
    const failed = run([lift, scene({ contacts: feet }), audit]);
    expect(metrics(failed).failures.some((f) => f.rule === 'contactGap')).toBe(true);
    expect(metrics(failed).supportSamples).toBe(0);
    const sparse = run([scene({ substeps: 1, contacts: [] }), audit], source(1));
    expect(metrics(sparse).failures.map((f) => f.rule)).toEqual(
      expect.arrayContaining(['unmeasuredFlight', 'sampleCoverage']),
    );
  });
  it('detects a head collision strictly between frames and samples off-grid authored poses', () => {
    const c = source(2);
    sampler.solve(c, 0);
    const center = sampler.rig.position('head');
    center.x += 0.3;
    const options = { obstacles: [{ name: 'beam', center: center.toArray(), radius: 0.02 }] };
    const across = {
      ...belt,
      points: [
        { frame: 0, p: [0, 0, 0] },
        { frame: 2, p: [1.2, 0, 0] },
      ],
    };
    const r = run([across, scene(options), audit], c);
    expect(metrics(r).failures).toContainEqual(
      expect.objectContaining({
        bone: 'head',
        other: 'obstacle:beam',
        rule: 'obstacle',
        from: 0.5,
        to: 0.5,
      }),
    );
    const authored = run([move(0.125, [0, -0.02, 0]), move(0.25, [0, 0, 0]), audit], c);
    expect(metrics(authored)).toMatchObject({ samplesChecked: 7, dynamicSamples: 3 });
    expect(metrics(authored).failures).toContainEqual(
      expect.objectContaining({ rule: 'floorPenetration', frame: 0.125 }),
    );
  });
  it('uses root travel at loop seams and rejects an unmatched end pose', () => {
    const c = source();
    c.project.loop = { enabled: true, start: 0, end: 8 };
    const loop = run([scene({}), audit], c);
    expect(metrics(loop)).toMatchObject({ loopTravel: [0, 0, 0], dynamicSamples: 17, ok: true });
    const broken = run(
      [{ op: 'key', frame: 8, controls: { head: { rotationDeg: [0, 20, 0] } } }, audit],
      c,
    );
    expect(metrics(broken).failures).toContainEqual(
      expect.objectContaining({ rule: 'loopRotation', frame: 8, bone: 'head' }),
    );
  });
});

describe('editable physical correction', () => {
  it('samples an exact time window and retimes only the selected markers with the editor semantics', () => {
    const controls = ['head'];
    const key = (frame: number, y: number) => ({
      op: 'key',
      frame,
      controls: { head: { rotationDeg: [0, y, 0] } },
    });
    const retime = { op: 'retime', controls, from: 2, to: 6, edit: { kind: 'scale', factor: 2 } };
    const out = run([
      scene({ contacts: feet }),
      key(2, 5),
      key(6, 10),
      retime,
      { op: 'sample', from: 2.25, to: 3, substeps: 2, controls },
    ]);
    expect(out.project.end).toBe(10);
    expect(out.results[3]).toMatchObject({
      end: 10,
      selection: [
        { id: 'head', frame: 2 },
        { id: 'head', frame: 10 },
      ],
    });
    expect(out.results[4]).toMatchObject({
      frames: [{ frame: 2.25 }, { frame: 2.5 }, { frame: 3 }],
    });
    expect(out.project.physicalModel?.contacts).toEqual(feet);
    expect(() =>
      run([key(2, 5), key(6, 10), key(8, 15), { ...retime, edit: { kind: 'nudge', frames: 2 } }]),
    ).toThrow(/overlap/);
    expect(() => run([{ ...retime, edit: { kind: 'duplicate' } }])).toThrow(/destination/);
    expect(() => run([{ op: 'sample', from: 7, to: 2 }])).toThrow(/ordered/);
  });
  it('repairs bad foot and hand holds in the example, exports and reopens ordinary editable keys', async () => {
    const { report, output } = await runJob(
      sampler,
      await example('repair'),
      undefined,
      undefined,
      true,
    );
    const before = report.results.at(-3) as Report;
    expect(before.ok).toBe(false);
    expect(before.physics?.failures.map((f) => f.rule)).toEqual(
      expect.arrayContaining(['footSlide', 'handSlip']),
    );
    expect(report.results.at(-2)).toMatchObject({
      op: 'stabilize',
      ok: true,
      blocked: [],
      controls: expect.arrayContaining(['foot_l', 'foot_r', 'hand_l']),
    });
    expect(metrics(report).peak.driftMm).toBeLessThan(0.1);
    const saved = await runJob(
      sampler,
      {
        operations: [{ op: 'describe' }, { op: 'keys', controls: ['hand_l'] }, { op: 'validate' }],
      },
      output,
    );
    expect(saved.report).toMatchObject({
      ok: true,
      edited: false,
      checked: 'clip',
      clipId: report.clipId,
      end: 36,
    });
    expect(saved.report.results[0]).toHaveProperty('physics.contacts');
    expect(saved.report.results[1]).toHaveProperty('tracks.hand_l.channels.px.keys');
    expect(metrics(saved.report).peak).toEqual(metrics(report).peak);
  }, 60000);
  it('keeps failed checks when an unconfigured take is saved and never promotes an audit to a stored rule', async () => {
    const { report, output } = await runJob(
      sampler,
      { create: { name: 'Hover', end: 8, fps: 30 }, operations: [move(0, [0, 0.1, 0])] },
      undefined,
      undefined,
      true,
    );
    expect(report.ok).toBe(true);
    const r = await runJob(sampler, { operations: [audit] }, output, undefined, true);
    expect(r.report).toMatchObject({ ok: false, edited: false, checked: 'clip' });
    expect(metrics(r.report).peak.flightMps2).toBeCloseTo(9.81);
    const legacy = await runJob(sampler, { operations: [{ op: 'validate' }] }, r.output);
    expect(last(legacy.report)).not.toHaveProperty('physics');
  });
  it('moves the pelvis to support a single foot and reports blocked FK holds without switching modes', () => {
    const r = run([...ik, scene({ contacts: [feet[0]] }), { op: 'stabilize' }]);
    expect(r.results.at(-1)).toMatchObject({
      before: { ok: false },
      after: { ok: true },
      controls: ['hips'],
    });
    const fk = run([belt, scene({ contacts: feet })]);
    const c = { ...source(), project: fk.project };
    const blocked = run([{ op: 'stabilize' }], c);
    expect(blocked).toMatchObject({ ok: false, edited: false });
    expect(blocked.results[0]).toMatchObject({
      controls: [],
      notes: expect.arrayContaining([expect.stringMatching(/inactive/)]),
    });
    expect(blocked.project).toEqual(c.project);
  });
  it('keeps an unrepairable hover and refuses to claim that angular fix repaired physics', () => {
    const r = run([
      scene({ contacts: [] }),
      move(0, [0, 0.15, 0]),
      { op: 'fix' },
      { op: 'stabilize' },
    ]);
    expect(r.results[2]).toMatchObject({
      changes: [],
      ok: false,
      blocked: [expect.objectContaining({ id: 'flight:pelvis' })],
    });
    expect(r.results[3]).toMatchObject({
      controls: [],
      ok: false,
      blocked: [expect.objectContaining({ id: 'flight:pelvis' })],
    });
    expect(sample(r.project.tracks.root, 4).p[1]).toBeCloseTo(0.15);
  });
  it('rejects unreachable strict paths, locked channels and generated motion over an authored take atomically', () => {
    const c = source(),
      saved = clone(c);
    expect(() =>
      run(
        [
          { op: 'mode', limb: 'arm_l', mode: 'ik', frame: 0 },
          {
            ...belt,
            control: 'hand_l',
            points: [
              { frame: 0, p: [5, 3, 0] },
              { frame: 8, p: [7, 3, 0] },
            ],
          },
        ],
        c,
      ),
    ).toThrow(/missed/);
    expect(() => run([move(2, [0.1, 0, 0]), { op: 'walk', steps: 2, distance: 1 }], c)).toThrow(
      /fresh clip/,
    );
    expect(c).toEqual(saved);
    c.project.tracks.root.keyLock = true;
    expect(() => run([belt], c)).toThrow(/locked/i);
    expect(sample(c.project.tracks.root, 8).p).toEqual([0, 0, 0]);
  });
  it.each([
    { massKg: -1 },
    { floorY: Infinity },
    { substeps: 2.5 },
    { gravityMps2: 0 },
    { groundVelocity: [0, 0.1, 0] },
    { maxMomentNm: { head: 1 } },
    { maxMomentNm: { calf_l: -1 } },
    { contacts: [feet[0], feet[0]] },
    { contacts: [{ ...feet[0], target: [0, 0.5, 0] }] },
    { contacts: [{ ...feet[0], relativeTo: 'pelvis' }] },
    { contacts: [{ ...feet[0], patch: 'roll' }] },
    { payloads: [{ body: 'no-such-bone', massKg: 1 }] },
    { loads: [{ body: 'hand_r', from: 0, to: 9, forceN: [1, 2, 3] }] },
    { obstacles: [{ name: 'box', min: [1, 1, 1], max: [0, 2, 2] }] },
    { tolerances: { unsupported: 42 } },
  ])('rejects invalid scene data %j', (physics) => {
    expect(() => run([scene(physics)])).toThrow(/operations\[0\]/);
  });
});

describe('generated takes on the shipped body', () => {
  it.each([24, 30, 60])(
    'supports four alternating steps at %i fps with subframe contact checks',
    async (fps) => {
      const job = await example('walk');
      job.create.fps = fps;
      job.create.end = Math.round(fps * 3.2);
      const { report, output } = await runJob(sampler, job, undefined, undefined, true);
      expect(report.ok, JSON.stringify(last(report).failures.slice(0, 3))).toBe(true);
      expect(metrics(report).peak.driftMm).toBeLessThan(2);
      expect(metrics(report).peak.supportExcessMm).toBeLessThan(2);
      expect(metrics(report).flightSamples).toBe(0);
      expect(metrics(report).distributionCounts.infeasible).toBe(0);
      if (fps === 30)
        expect(metrics(report).distributionCounts.solved).toBe(metrics(report).supportSamples);
      const patches = metrics(report).spans.map((x) => x.patch);
      expect(patches).toEqual(expect.arrayContaining(['heel', 'sole', 'toe']));
      const reopened = await runJob(sampler, { operations: [{ op: 'validate' }] }, output);
      expect(reopened.report.ok).toBe(true);
      expect(metrics(reopened.report).peak).toEqual(metrics(report).peak);
    },
    120000,
  );
  it.each([24, 30, 60])(
    'solves the airborne COM and rotational residual at %i fps',
    async (fps) => {
      const job = await example('jump');
      job.create.fps = fps;
      job.create.end = Math.round(1.7 * fps);
      const a = Math.round(0.6 * fps),
        b = fps;
      Object.assign(job.operations[0], { takeoff: a, land: b });
      const { report, output } = await runJob(sampler, job, undefined, undefined, true);
      const m = metrics(report);
      expect(report.ok, JSON.stringify(last(report).failures.slice(0, 3))).toBe(true);
      expect(m.flightSamples).toBe(2 * (b - a) - 1);
      expect(m.distributionCounts.infeasible).toBe(0);
      expect(m.peak.flightMps2).toBeLessThan(0.02);
      expect(m.peak.flightTorqueNm).toBeLessThan(1);
      const heights = m.samples!.map((row) => row.com[1]);
      expect(heights[a + b] - heights[2 * a]).toBeCloseTo((9.81 * ((b - a) / fps) ** 2) / 8, 5);
      const saved = await runJob(sampler, { operations: [{ op: 'validate' }] }, output);
      expect(metrics(saved.report).peak).toEqual(m.peak);
    },
    120000,
  );
});

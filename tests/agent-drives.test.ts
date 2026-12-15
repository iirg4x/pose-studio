import { readFile } from 'node:fs/promises';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  acceleration,
  airForce,
  flightPath,
  windAt,
  reaction,
  type BodyState,
} from '../src/agent/centroidal';
import { runOperations } from '../src/agent/commands';
import { driveJump } from '../src/agent/forceDrive';
import { loadAgentRig, runJob } from '../src/agent/headless';
import { envelope, physicalSettings } from '../src/agent/physicalModel';
import type { Clip, PoseSampler } from '../src/agent/poseSampler';
import { inspectSpine } from '../src/agent/spine';
import type { validateMotion } from '../src/agent/validation';
import { blankProject } from '../src/core/assets';
import { clone, sample } from '../src/core/model';

let sampler: PoseSampler;
beforeAll(async () => {
  const b = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
});
function source(end = 16): Clip {
  const p = blankProject(sampler.rig.restControls);
  p.fps = 30;
  p.end = end;
  return { project: p, frame: 0, drafts: {} };
}
const run = (ops: unknown[], clip = source()) => runOperations(clip, sampler, ops);
const job = async (name: string) =>
  JSON.parse(await readFile('docs/agent/' + name + '.json', 'utf8'));
const reportOf = (r: { results: unknown[] }) =>
  r.results.at(-1) as ReturnType<typeof validateMotion>;
const info = (r: { results: unknown[] }) => reportOf(r).physics!;
const audit = { op: 'audit', trace: true };
const scene = (physics: unknown) => ({ op: 'rules', physics });
const limits = () => physicalSettings(sampler, source(), {});
const offset = (frame: number, twistDeg: number, flexionDeg = 0, sideBendDeg = 0) => ({
  frame,
  twistDeg,
  flexionDeg,
  sideBendDeg,
});

describe('five joint rotation', () => {
  it('measures a curved spine independently of world rotation and adds a twist without erasing the bend', () => {
    const base = source(),
      old = clone(base);
    const first = { op: 'spine', points: [offset(0, -15, 22, 3), offset(15, 23, 14)] };
    const r = run(
      [
        {
          op: 'key',
          frame: 0,
          controls: { root: { rotationDeg: [5, 65, 9] }, hips: { rotationDeg: [9, 22, 4] } },
        },
        first,
        { op: 'spine', additive: true, points: [offset(0, 20), offset(15, -20)] },
        { op: 'read', frame: 0 },
      ],
      base,
    );
    expect(r.ok).toBe(true);
    expect(base).toEqual(old);
    expect(r.results.at(-1)).toHaveProperty('spine.pelvisToChest.twistDeg', expect.closeTo(5, 3));
    for (const [f, y, x, z] of [
      [0, 5, 22, 3],
      [15, 3, 14, 0],
    ]) {
      sampler.solve({ ...base, project: r.project }, f);
      const read = inspectSpine(sampler.rig);
      expect(read.pelvisToChest.flexionDeg).toBeCloseTo(x, 3);
      expect(read.pelvisToChest.twistDeg).toBeCloseTo(y, 3);
      expect(read.pelvisToChest.sideBendDeg).toBeCloseTo(z, 3);
      expect(read.joints).toHaveLength(5);
      for (const joint of read.joints) {
        expect(joint.lengthChangeMm).toBe(0);
        expect(joint.flexionDeg).toBeGreaterThan(1);
        expect(sample(r.project.tracks[joint.control], f).p).toEqual(
          sample(base.project.tracks[joint.control], f).p,
        );
      }
    }
  });
  it('supports deliberate distribution, gating by frame and a trailing response', () => {
    const points = [offset(2, 0), offset(7, 12), offset(16, 12)];
    const direct = run([{ op: 'spine', points, weights: [0, 0, 1, 0, 0] }]);
    const delayed = run([{ op: 'spine', points, responseHz: 3.8, dampingRatio: 0.86 }]);
    sampler.solve({ ...source(), project: direct.project }, 7);
    expect(inspectSpine(sampler.rig).joints.map((j) => j.twistDeg)).toEqual(
      [0, 0, 12, 0, 0].map((n) => expect.closeTo(n, 3)),
    );
    sampler.solve({ ...source(), project: delayed.project }, 7);
    const angle = inspectSpine(sampler.rig).pelvisToChest.twistDeg;
    expect(angle).toBeGreaterThan(0);
    expect(angle).toBeLessThan(11);
    sampler.solve({ ...source(), project: delayed.project }, 16);
    expect(inspectSpine(sampler.rig).pelvisToChest.twistDeg).toBeCloseTo(12, 0);
  });
  it.each([
    { points: [] },
    { points: [offset(5, 1), offset(4, 3)] },
    { points: [offset(3.1, 0)] },
    { points: [{ frame: 1, pitch: 10 }] },
    { weights: [0, 0, 0, 0, 0] },
    { weights: [1, 2, 3, 4] },
    { additive: 0 },
    { responseHz: 0 },
    { dampingRatio: 1 },
    { points: [{ frame: 0, twistDeg: null }] },
  ])('rejects an ambiguous spinal edit %o', (patch) => {
    expect(() => run([{ op: 'spine', points: [offset(0, 1)], ...patch }])).toThrow();
  });
});

describe('forces, mass and air', () => {
  it('measures rotational inertia when a torso spins without translating its centre', () => {
    const center = new Vector3(0, 1, 0),
      width = 0.08,
      depth = 0.06,
      mass = 20,
      hz = 1000;
    const frame = (q: number): BodyState => ({
      com: center,
      loads: [],
      segments: [
        {
          id: 'thorax',
          kg: mass,
          center,
          radius: new Vector3(0, 0.12, 0),
          section: [
            new Vector3(width * Math.cos(q), 0, -width * Math.sin(q)),
            new Vector3(depth * Math.sin(q), 0, depth * Math.cos(q)),
          ],
        },
      ],
    });
    const I = mass * (width ** 2 + depth ** 2),
      w = 3,
      alpha = 5;
    const r = reaction(
      frame(-w / hz + (0.5 * alpha) / hz ** 2),
      frame(0),
      frame(w / hz + (0.5 * alpha) / hz ** 2),
      hz,
      { ...limits(), totalKg: mass },
    );
    expect(r.velocity.length()).toBe(0);
    expect(r.angularMomentum.y).toBeCloseTo(I * w, 5);
    expect(r.kineticJ).toBeCloseTo(0.5 * I * w * w, 5);
    expect(r.moment.y).toBeCloseTo(I * alpha, 4);
  });
  it('loads two regional spinal boundaries independently from the arms', () => {
    const load = { body: 'spine_05', from: 0, to: 16, forceN: [0, 0, 0], torqueNm: [0, 8, 0] };
    const r = run([
      scene({ trunk: 'regional' }),
      audit,
      scene({ loads: [load], maxMomentNm: { spine_03: 1 } }),
      audit,
    ]);
    const base = (r.results[1] as ReturnType<typeof validateMotion>).physics!.samples![8].dynamics!
      .jointLoads!;
    const loaded = info(r).samples![8].dynamics!.jointLoads!;
    for (const n of ['spine_01', 'spine_03']) {
      expect(loaded[n].momentNm[1] - base[n].momentNm[1]).toBeCloseTo(-8, 4);
      expect(loaded[n].forceN).toEqual(base[n].forceN);
    }
    expect(loaded.upperarm_l).toEqual(base.upperarm_l);
    expect(info(r).failures).toContainEqual(
      expect.objectContaining({
        rule: 'jointMoment',
        bone: 'spine_03',
        side: 'center',
        unit: 'Nm',
      }),
    );
    expect(() => run([scene({ trunk: 'lumped', maxMomentNm: { spine_01: 9 } })])).toThrow(
      /regional/,
    );
  });
  it('applies quadratic drag in the relative flow and smoothly interpolates wind reversals', () => {
    const air = { ...limits().air, densityKgM3: 1.2, dragAreaM2: 0.5 };
    expect(airForce(new Vector3(10, 0, 0), air).x).toBeCloseTo(-30, 5);
    expect(airForce(new Vector3(20, 0, 0), air).x).toBeCloseTo(-120, 5);
    const cfg = physicalSettings(sampler, source(), {
      air: { windMps: [10, 0, 0], windKeys: [{ frame: 10, windMps: [-10, 0, 0] }] },
    });
    expect(windAt(cfg.air, 5).length()).toBe(0);
    expect(airForce(new Vector3(10, 0, 0), cfg.air, 0).length()).toBe(0);
    expect(airForce(new Vector3(), cfg.air, 10).x).toBeLessThan(0);
    expect(windAt(cfg.air, 16).x).toBe(-10);
  });
  it('integrates the same push at different masses and preserves momentum and frame-rate independence', () => {
    const cfg = limits();
    const take = (m: number, fps: number, densityKgM3 = 1.225) =>
      driveJump({ ...cfg, totalKg: m, air: { ...cfg.air, densityKgM3 } }, fps, 2.8 * fps, {
        takeoff: (26 * fps) / 30,
        impulseNs: 165,
        loadSeconds: 0.58,
      });
    const light = take(75, 30),
      heavy = take(90, 30),
      vacuum = take(75, 30, 0);
    expect(heavy.launchV).toBeLessThan(light.launchV);
    expect(heavy.land).toBeLessThan(light.land);
    expect(heavy.rise).toBeLessThan(light.rise);
    expect(vacuum.launchV).toBeCloseTo(165 / 75, 4);
    expect(vacuum.rise).toBeCloseTo(vacuum.launchV ** 2 / (2 * cfg.gravityMps2), 4);
    expect(light.rise).toBeLessThan(vacuum.rise);
    expect(take(75, 60).rise).toBeCloseTo(light.rise, 5);
    const a = light.rows[26];
    expect(a.groundImpulseNs - (75 * 9.81 * 26) / 30 + a.airImpulseNs).toBeCloseTo(
      75 * light.launchV,
      5,
    );
    expect(light.rows.slice(26, light.land + 1).every((r) => r.normalN < 1e-6)).toBe(true);
    expect(light.rows[light.land].velocity).toBeLessThan(-2);
    expect(light.rows[light.land + 1].netN).toBeGreaterThan(0);
    expect(light.rows.every((r) => r.normalN >= 0)).toBe(true);
  });
  it('fits fixed endpoints under a reversing wind and a finite force pulse', () => {
    const cfg = physicalSettings(sampler, source(40), {
      air: { windMps: [12, 0, 1], windKeys: [{ frame: 25, windMps: [-20, 1, 0] }] },
      loads: [{ body: 'pelvis', from: 5, to: 21, forceN: [80, 0, 0], envelope: 'pulse' }],
    });
    const a = new Vector3(0, 1, 0),
      b = new Vector3(0.5, 1.2, 2),
      p = flightPath(a, b, 3, 28, 30, cfg);
    expect(p[0].distanceTo(a)).toBe(0);
    expect(p.at(-1)!.distanceTo(b)).toBeLessThan(1e-12);
    for (let i = 1; i < p.length - 1; i++) {
      const v = p[i + 1]
        .clone()
        .sub(p[i - 1])
        .multiplyScalar(15);
      const f = airForce(v, cfg.air, i + 3).addScaledVector(
        new Vector3(80, 0, 0),
        envelope(cfg.loads[0], i + 3),
      );
      const acc = acceleration(p[i - 1], p[i], p[i + 1], 30);
      expect(
        acc
          .add(new Vector3(0, cfg.gravityMps2, 0))
          .multiplyScalar(cfg.totalKg)
          .distanceTo(f),
      ).toBeLessThan(0.0001);
    }
  });
  it.each([
    { air: { densityKgM3: -1 } },
    { air: { dragAreaM2: null } },
    { air: { windMps: [1, 2] } },
    {
      air: {
        windKeys: [
          { frame: 2, windMps: [1, 0, 0] },
          { frame: 2, windMps: [-1, 0, 0] },
        ],
      },
    },
    { air: { windKeys: [{ frame: 17, windMps: [0, 1, 0] }] } },
    { air: { unknown: true } },
    { spine: { twistScale: -1 } },
    { trunk: 'unlisted' },
    { dynamicsStep: 'invalid' },
    { loads: [{ body: 'pelvis', from: 4, to: 4, envelope: 'pulse', forceN: [0, 0, 0] }] },
  ])('rejects invalid environmental settings %o', (cfg) =>
    expect(() => run([scene(cfg)])).toThrow(),
  );
});

describe('author, audit and reopen native motion', () => {
  it('times the rotation of the lower back and ribs independently through a loaded landing', async () => {
    const { report, output } = await runJob(
      sampler,
      await job('launch'),
      undefined,
      undefined,
      true,
    );
    const q = info(report),
      rows = q.samples!;
    expect(report.ok).toBe(true);
    expect(report.results[1]).toMatchObject({
      land: 40,
      measuredRiseM: expect.closeTo(0.24555, 4),
      drive: { massKg: 75, impulseNs: 165 },
    });
    expect(q.peak.flightMps2).toBeLessThan(0.001);
    expect(q.peak.flightTorqueNm).toBeLessThan(0.05);
    expect(q.peak.bodyWeights).toBeGreaterThan(3);
    const recovery = rows.filter((r) => r.frame >= 40);
    const peak = (i: number) =>
      recovery.reduce((a, b) =>
        a.spine.joints[i].flexionDeg > b.spine.joints[i].flexionDeg ? a : b,
      );
    expect(peak(4).frame).toBeGreaterThan(peak(0).frame);
    expect(peak(2).spine.pelvisToChest.flexionDeg).toBeGreaterThan(40);
    expect(
      rows.every((r) => r.spine.joints.every((j) => Math.abs(j.lengthChangeMm) < 0.0001)),
    ).toBe(true);
    expect(rows[57].dynamics!.dragN[1]).toBeLessThan(0);
    expect(rows[76].dynamics!.dragN[1]).toBeGreaterThan(0);
    const reopened = await runJob(sampler, { operations: [audit] }, output);
    expect(info(reopened.report).peak).toEqual(q.peak);
    const damaged = await runJob(
      sampler,
      {
        operations: [
          { op: 'key', frame: 32, controls: { root: { p: [0.035, 0, 0] } } },
          audit,
          { op: 'stabilize', support: false, plants: false, flight: true },
          audit,
        ],
      },
      output,
    );
    expect(damaged.report.results[1]).toMatchObject({
      ok: false,
      failures: expect.arrayContaining([expect.objectContaining({ rule: 'flight' })]),
    });
    expect(info(damaged.report).peak.flightMps2).toBeLessThan(0.01);
    expect(damaged.report.ok).toBe(true);
  }, 120000);
  it('walks on loaded feet with reciprocal counter-rotation and measurable joint efforts', async () => {
    const { report } = await runJob(sampler, await job('stride'));
    const q = info(report),
      twist = q.samples!.map((r) => r.spine.pelvisToChest.twistDeg);
    expect(report.ok).toBe(true);
    expect(q.peak.driftMm).toBeLessThan(1);
    expect(q.distributionCounts).toEqual({ solved: 239, infeasible: 0, unresolved: 0 });
    expect(q.flightSamples).toBe(0);
    expect(Math.min(...twist)).toBeLessThan(-15);
    expect(Math.max(...twist)).toBeGreaterThan(15);
    expect(q.effortSamples).toBeGreaterThan(230);
  }, 120000);
  it('shifts and recovers after reversing gusts while the stance stays planted', async () => {
    const { report, output } = await runJob(sampler, await job('gust'), undefined, undefined, true);
    const q = info(report),
      rows = q.samples!;
    expect(report.ok).toBe(true);
    expect(q.distributionCounts).toEqual({ solved: 283, infeasible: 0, unresolved: 0 });
    expect(q.peak.driftMm).toBeLessThan(0.001);
    expect(rows[48].dynamics!.dragN[0]).toBeGreaterThan(125);
    expect(rows[138].dynamics!.dragN[0]).toBeLessThan(-110);
    expect(rows[87].spine.pelvisToChest.sideBendDeg).toBeGreaterThan(20);
    expect(rows[171].spine.pelvisToChest.sideBendDeg).toBeLessThan(-20);
    expect(rows[88].spine.pelvisToChest.twistDeg).toBeLessThan(-16);
    expect(rows[172].spine.pelvisToChest.twistDeg).toBeGreaterThan(16);
    expect(Math.abs(rows.at(-1)!.com[0])).toBeLessThan(0.005);
    const reread = await runJob(sampler, { operations: [audit] }, output);
    expect(info(reread.report).samples?.[171].spine).toEqual(rows[171].spine);
  }, 120000);
  it('models a timed force independently of the air and reports its integrated impulse', () => {
    const load = { body: 'spine_05', from: 5, to: 25, envelope: 'pulse', forceN: [40, 0, 0] };
    const result = run(
      [scene({ air: { densityKgM3: 0 }, loads: [load] }), { op: 'react' }, audit],
      source(54),
    );
    expect(result.results[1]).toMatchObject({
      drive: { impulseNs: [expect.closeTo(40 / 3, 4), 0, 0], peakDragN: 0 },
    });
    const rows = info(result).samples!;
    expect(rows[10].loads[0].forceN[0]).toBe(0);
    expect(rows[30].loads[0].forceN[0]).toBe(40);
    expect(rows[31].dynamics!.dragN[0]).toBeCloseTo(0, 5);
    expect(rows[42].spine.pelvisToChest.twistDeg).toBeLessThan(-1);
  }, 30000);
  it('disallows a stance or launch that would silently discard the user’s work or inputs', () => {
    expect(() =>
      run([{ op: 'key', frame: 1, controls: { hips: { p: [0, 0.1, 0] } } }, { op: 'react' }]),
    ).toThrow(/fresh/);
    expect(() => run([{ op: 'jump', takeoff: 26, land: 40, impulseNs: 165 }], source(84))).toThrow(
      /Omit land/,
    );
    expect(() =>
      run(
        [scene({ air: { windMps: [2, 0, 0] } }), { op: 'jump', takeoff: 26, impulseNs: 165 }],
        source(84),
      ),
    ).toThrow(/vertical/);
    expect(() =>
      run([scene({ payloads: [{ body: 'hand_l', massKg: 4 }] }), { op: 'react' }]),
    ).toThrow(/free body/);
  });
});

describe('direction and support during a turn', () => {
  it('aims in world space and shares the rotation without moving the root', () => {
    const points = [
      { frame: 0, p: [0.1, 1.4, 2] },
      { frame: 16, p: [1.4, 1.5, 2] },
    ];
    const start = { op: 'key', frame: 0, controls: { root: { rotationDeg: [5, 12, 3] } } };
    const pose = run([start]);
    const result = run([
      start,
      { op: 'look', points, spineShare: 0.47, requireDeg: 0.02 },
      { op: 'read', frame: 16, controls: [] },
    ]);
    expect(result.ok).toBe(true);
    expect(result.project.tracks.root).toEqual(pose.project.tracks.root);
    const aim = result.results[1] as {
      worst: { errorDeg: number };
      measured: { errorDeg: number }[];
    };
    expect(aim.worst.errorDeg).toBeLessThan(0.01);
    expect(aim.measured[1].errorDeg).toBeLessThan(0.0001);
    const body = inspectSpine(sampler.rig);
    expect(body.pelvisToChest.twistDeg).toBeGreaterThan(10);
    expect(body.joints.every((j) => Math.abs(j.lengthChangeMm) < 0.0001)).toBe(true);
    const neck = run([start, { op: 'look', points }]);
    expect(neck.project.tracks.chest).toEqual(pose.project.tracks.chest);
    expect(() => run([start, { op: 'look', points, responseHz: 2, requireDeg: 0.1 }])).toThrow(
      /Gaze missed/,
    );
  });
  it('exposes timing lag while letting the neck stabilize the face independently', () => {
    const options = {
      op: 'look',
      spineShare: 0.48,
      responseHz: 3.5,
      points: [
        { frame: 0, p: [0, 1.6, 2] },
        { frame: 16, p: [4, 1.6, 0.3] },
      ],
    };
    const a = run([options]),
      b = run([{ ...options, lockGaze: true }]);
    const err = (q: typeof a) => (q.results[0] as { worst: { errorDeg: number } }).worst.errorDeg;
    expect(err(a)).toBeGreaterThan(5);
    expect(err(b)).toBeLessThan(0.2);
    expect(a.project.tracks.spine_04).toEqual(b.project.tracks.spine_04);
    expect(a.project.tracks.head).not.toEqual(b.project.tracks.head);
    expect(() => run([{ ...options, lockGaze: true, spineShare: 1 }])).toThrow(/neck/);
    expect(() => run([{ ...options, preserveSupport: true }])).toThrow(/grounded/);
    expect(() =>
      run([{ ...options, points: [{ frame: 4, p: [1, 2, 3], unrecognized: 1 }] }]),
    ).toThrow(/Unknown/);
  });
  it('refits a turning walk from measured pressure without sliding feet or changing authored hip rotations', async () => {
    const turn = await job('turn');
    const base = run([...turn.operations.slice(0, 2), audit], source(120));
    const saved = { ...source(120), project: base.project };
    const unsupported = run([{ ...turn.operations[2], preserveSupport: false }, audit], saved);
    expect(reportOf(unsupported).failures).toContainEqual(
      expect.objectContaining({ rule: 'support' }),
    );
    const current = run([turn.operations[2], audit], saved);
    expect(current.ok, JSON.stringify(reportOf(current).failures.slice(0, 2))).toBe(true);
    expect(info(current).distributionCounts).toEqual({ solved: 239, infeasible: 0, unresolved: 0 });
    expect(current.results[0]).toHaveProperty('support.maxHeightErrorMm', expect.closeTo(0, 3));
    expect((current.results[0] as { worst: { errorDeg: number } }).worst.errorDeg).toBeLessThan(
      0.5,
    );
    for (const id of ['foot_l', 'foot_r', 'root'] as const)
      expect(current.project.tracks[id]).toEqual(base.project.tracks[id]);
    const rows = info(current).samples!,
      original = info(base).samples!;
    for (let i = 0; i < rows.length; i++) {
      expect(sample(current.project.tracks.hips, i / 2).q).toEqual(
        sample(base.project.tracks.hips, i / 2).q,
      );
      expect(rows[i].com[1]).toBeCloseTo(original[i].com[1], 5);
      if (i > 0 && i < rows.length - 1) {
        const x = rows[i].dynamics!.cop!,
          y = original[i].dynamics!.cop!;
        expect(Math.hypot(x[0] - y[0], x[2] - y[2])).toBeLessThan(0.0001);
      }
    }
  }, 120000);
  it('can preserve support during an independent spine edit', () => {
    const result = run(
      [
        { op: 'react' },
        {
          op: 'spine',
          preserveSupport: true,
          additive: true,
          points: [offset(0, 0), offset(19, -22, 12), offset(39, 0)],
        },
        audit,
      ],
      source(39),
    );
    expect(result.ok).toBe(true);
    expect(result.results[1]).toHaveProperty('support.maxHeightErrorMm', expect.closeTo(0, 3));
    expect(info(result).samples![38].spine.pelvisToChest.twistDeg).toBeCloseTo(-22, 3);
  }, 30000);
});

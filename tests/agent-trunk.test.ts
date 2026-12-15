import { readFile } from 'node:fs/promises';
import { MathUtils, Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { reaction } from '../src/agent/centroidal';
import { floorTwist } from '../src/agent/floorTwist';
import { loadAgentRig, runJob } from '../src/agent/headless';
import type { PoseSampler } from '../src/agent/poseSampler';
import { planWalk } from '../src/agent/planWalk';
import type { inspectGait } from '../src/agent/inspectGait';
import type { validateMotion } from '../src/agent/validation';
import { trunkFrame, trunkMotion } from '../src/agent/trunkMotion';

const vector = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const yaw = (angle: number) =>
  new Quaternion().setFromAxisAngle(vector(0, 1, 0), MathUtils.degToRad(angle));
const report = (op: unknown) => (op as ReturnType<typeof validateMotion>).physics!;
const gait = (op: unknown) => op as ReturnType<typeof inspectGait>;

describe('solved rotations and twisting moments', () => {
  it('does not interpret the route heading, angle wrap or a quaternion sign as head acceleration', () => {
    const rows = Array.from({ length: 25 }, (_, i) => {
      const root = 175 + i;
      const head = yaw(172 + i + root);
      if (i === 10) head.set(-head.x, -head.y, -head.z, -head.w);
      const q = yaw(root);
      return {
        frame: i / 4,
        trunk: trunkFrame(
          MathUtils.euclideanModulo(root + 180, 360) - 180,
          head,
          q,
          q,
          vector(1).applyQuaternion(q),
        ),
      };
    });
    const m = trunkMotion(rows, 30, 4, false);
    expect(m).toMatchObject({ reference: 'rootHeading', halfWindowMs: 25, periodic: false });
    expect(m.head.yawRangeDeg).toBeCloseTo(24, 6);
    expect(m.head.peakSpeed!.degPerSec).toBeCloseTo(120, 6);
    expect(m.head.peakAcceleration!.degPerSec2).toBeLessThan(0.001);
    for (const r of [m.shoulders, m.pelvis, m.ribs]) {
      expect(r.peakSpeed!.degPerSec).toBe(0);
      expect(r.rmsDegPerSec2).toBe(0);
    }
    const short = trunkMotion(rows.slice(0, 2), 30, 4, false);
    expect(short.head.peakAcceleration).toBeNull();
  });
  it('locates a sharp head movement on the loop boundary and skips duplicate timing', () => {
    const rows = Array.from({ length: 41 }, (_, i) => ({
      frame: i / 2,
      trunk: trunkFrame(0, yaw(i % 40 === 0 ? 6 : 0), yaw(0), yaw(0), vector(1)),
    }));
    const loop = trunkMotion(rows, 30, 2, true);
    expect(loop.head.peakAcceleration!.frame).toBe(0);
    expect(loop.head.peakAcceleration!.degPerSec2).toBeCloseTo(12 * 30 ** 2);
    expect(trunkMotion(rows, 30, 2, false).head.peakAcceleration!.degPerSec2).toBeCloseTo(
      6 * 30 ** 2,
    );
  });
  it('explains a signed applied couple, rotating payload and pressure offset without assigning common acceleration to a limb', () => {
    const state = (x: number, z: number, t = 0) => {
      const com = vector(x, 1, z);
      return {
        com,
        frame: 1.5,
        supportBySide: { l: [], r: [vector(x, 0, z)] },
        loads: [
          {
            point: com.clone().add(vector(0, 0.5, 1)),
            force: vector(3, 0, 0),
            torque: vector(0, 5, 0),
          },
        ],
        segments: [
          { id: 'hand_l', center: com.clone().add(vector(0, 0, 0.1)), radius: vector(), kg: 10 },
          {
            id: 'payload_0',
            body: 'hand_r',
            center: com.clone().add(vector(0, 0, -0.1)),
            radius: vector(0.1, 0, t),
            kg: 10,
          },
        ],
      };
    };
    const run = (x: number, z: number) => {
      const b = state(x, z);
      const w = reaction(state(x, z), b, state(x + 0.02, z + 0.013, 0.03), 10, {
        totalKg: 20,
        gravityMps2: 9.81,
        floorY: 0,
      });
      const twist = floorTwist();
      twist.observe({ ...b, supportBySide: { l: [], r: [] } }, w);
      twist.observe(b, { ...w, cop: null, yaw: null });
      expect(twist.report.peaks).toEqual({});
      twist.observe(b, w);
      twist.observe({ ...b, frame: 4 }, w);
      expect(twist.report.count).toEqual({ l: 0, r: 2, both: 0 });
      return twist.report.peaks.r!;
    };
    const q = run(0, 0);
    expect(q).toEqual(run(-10, 5));
    expect(q).toMatchObject({ frame: 1.5, support: 'r', externalNm: -8, bodyNm: -3 });
    expect(q.segments[0]).toEqual({
      segment: 'payload_0',
      bone: 'hand_r',
      side: 'right',
      orbitNm: 0,
      spinNm: -3,
      totalNm: -3,
    });
    expect(q.segments[1].orbitNm).toBe(0);
    expect(Math.abs(q.pressureNm)).toBeGreaterThan(0.01);
    expect(q.bodyNm + q.externalNm + q.pressureNm).toBeCloseTo(q.freeMomentNm, 5);
  });
});

describe('hip, rib and head phasing', () => {
  let sampler: PoseSampler;
  beforeAll(async () => {
    sampler = await loadAgentRig(Uint8Array.from(await readFile('public/assets/manny.glb')).buffer);
  });
  it('keeps marks intact and checks the blend before writing any pose', () => {
    const options = { distance: 1.514, steps: 2, cycle: true, rhythm: { footRoll: 1, seed: 23 } };
    const base = planWalk(options, 30, 32, 0);
    for (const trunkFollow of [0, 0.5, 1]) {
      const rhythm = { ...options.rhythm, trunkFollow };
      const plan = planWalk({ ...options, rhythm }, 30, 32, 0);
      expect(plan.steps).toEqual(base.steps);
      expect(plan.operation.rhythm).toEqual(rhythm);
    }
    for (const trunkFollow of [-0.01, NaN, 1.01]) {
      const rhythm = { ...options.rhythm, trunkFollow };
      expect(() => planWalk({ ...options, rhythm }, 30, 32, 0)).toThrow(/trunkFollow/);
    }
  });
  it.each([
    { index: 32, end: 36, distance: 1.1, steps: 2, substeps: 4, wristTravelM: 0.45 },
    { index: 30, end: 57, distance: 2.88, steps: 4, substeps: 2, wristTravelM: 0.34 },
    { index: 19, end: 81, distance: 4.08, steps: 6, substeps: 2, wristTravelM: 0.5 },
  ])(
    'checks the knee catch and toe speed on a $end-frame cycle',
    async ({ index, end, distance, steps, substeps, wristTravelM }) => {
      const job = {
        create: { name: 'Landing', fps: 30, end },
        operations: [
          { op: 'rules', physics: { substeps } },
          {
            op: 'walk',
            drive: 'overground',
            distance,
            steps,
            cycle: true,
            lead: index % 2 ? 'l' : 'r',
            rhythm: {
              trunkFollow: 1,
              footRoll: 1,
              transfer: 1,
              stanceFit: 1,
              wristTravelM,
              seed: index * 79 + 31,
              variation: index % 4 === 0 ? 0.88 : 0.7,
              favor: index % 2 ? 'r' : 'l',
            },
          },
          { op: 'gait' },
          { op: 'audit' },
        ],
      };
      const result = (await runJob(sampler, job)).report;
      expect(result.ok).toBe(true);
      expect(report(result.results[3]).coverage.complete).toBe(true);
      expect(report(result.results[3]).distributionCounts.solved).toEqual(substeps * end + 1);
      expect(gait(result.results[2]).steps.every((s) => s.landing!.knee.mps2 < 30)).toBe(true);
    },
    60000,
  );
  it('keeps the stride on its marks, softens abrupt rotations and explains the implied floor moment', async () => {
    const job = JSON.parse(await readFile('docs/agent/trunk.json', 'utf8'));
    const { report: take, output } = await runJob(sampler, job, undefined, undefined, true);
    expect(take.ok).toBe(true);
    expect(take.results[2]).toMatchObject({ drive: { rhythm: { trunkFollow: 1 } } });
    const clip = gait(take.results[3]),
      physics = report(take.results[4]);
    expect(physics.coverage.complete).toBe(true);
    expect(physics.distributionCounts).toEqual({ solved: 509, infeasible: 0, unresolved: 0 });
    const { peaks, count } = physics.floorTwist;
    expect(count.l + count.r + count.both).toBe(509);
    for (const key of ['l', 'r', 'both'] as const) {
      const q = peaks[key]!;
      expect(q.support).toBe(key);
      const d = physics.samples!.find((row) => row.frame === q.frame)!.dynamics!;
      expect(q.freeMomentNm).toBe(d.freeMomentNm);
      expect(q.segments.some((s) => s.segment === 'thorax' && s.bone === 'spine_03')).toBe(true);
      expect(q.segments.some((s) => s.segment === 'thigh_' + (key === 'l' ? 'l' : 'r'))).toBe(true);
      expect(q.segments.map((s) => Math.abs(s.totalNm))).toEqual(
        q.segments.map((s) => Math.abs(s.totalNm)).sort((a, b) => b - a),
      );
      expect(q.segments.reduce((sum, s) => sum + s.totalNm, 0)).toBeCloseTo(q.bodyNm, 4);
      expect(q.bodyNm + q.externalNm + q.pressureNm).toBeCloseTo(q.freeMomentNm, 5);
    }
    expect(clip.trunk).toMatchObject({
      reference: 'rootHeading',
      periodic: true,
      halfWindowMs: 25,
    });
    expect(clip.trunk.ribs.yawRangeDeg).toBeGreaterThan(3);
    expect(clip.trunk.head.yawRangeDeg).toBeGreaterThan(1);
    expect(clip.trunk.pelvis.rollRangeDeg).toBeGreaterThan(2);
    expect(clip.steps.every((s) => s.landing!.knee.mps2 < 25 && s.clearance!.mm > 0)).toBe(true);
    const reopen = await runJob(
      sampler,
      { operations: [{ op: 'gait' }, { op: 'audit' }] },
      output,
      take.clipId,
    );
    expect(gait(reopen.report.results[0]).trunk).toEqual(clip.trunk);
    expect(report(reopen.report.results[1]).floorTwist).toEqual(physics.floorTwist);
    expect(report(reopen.report.results[1]).samples).toBeUndefined();
    const older = JSON.parse(await readFile('docs/agent/foot-roll.json', 'utf8'));
    const before = (await runJob(sampler, older)).report;
    expect(before.ok).toBe(true);
    const base = gait(before.results[3]);
    const steps = (g: typeof base) => g.steps.map(({ side, land, lift }) => [side, land, lift]);
    expect(steps(clip)).toEqual(steps(base));
    for (const region of ['head', 'shoulders', 'ribs'] as const) {
      expect(clip.trunk[region].rmsDegPerSec2!).toBeLessThan(base.trunk[region].rmsDegPerSec2!);
    }
    const peak = (p: typeof peaks) =>
      Math.max(Math.abs(p.l!.freeMomentNm), Math.abs(p.r!.freeMomentNm));
    expect(peak(peaks)).toBeLessThan(peak(report(before.results[4]).floorTwist.peaks));
  }, 120000);
});

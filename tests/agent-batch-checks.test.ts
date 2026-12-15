import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig } from '../src/agent/headless';
import { balanceRig } from '../src/agent/balanceRig';
import { physicalSettings } from '../src/agent/physicalModel';
import { Observer } from '../src/agent/motionObservations';
import { validateMotion } from '../src/agent/validation';
import { inspectGait } from '../src/agent/inspectGait';
import type { Clip, PoseSampler } from '../src/agent/poseSampler';
import { blankProject } from '../src/core/assets';
import { clone } from '../src/core/model';
let sampler: PoseSampler, clip: Clip;
const fresh = (): Clip => ({
  project: { ...blankProject(sampler.rig.restControls), end: 32, fps: 30 },
  frame: 0,
  drafts: {},
});
beforeAll(async () => {
  const file = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
  );
  const r = runOperations(fresh(), sampler, [
    {
      op: 'walk',
      drive: 'overground',
      distance: 1.43,
      cycle: true,
      lead: 'r',
      steps: 'auto',
      rhythm: { seed: 31, variation: 0.7 },
      carry: { side: 'l', massKg: 5 },
    },
  ]);
  expect(r.ok).toBe(true);
  clip = { ...fresh(), project: r.project };
}, 60000);

describe('adjacent whole-clip reads', () => {
  const v = { op: 'validate' },
    a = { op: 'audit', trace: true },
    g = { op: 'gait' };
  it.each([1, 2, 3, 4])(
    'agrees with separate calls at %i checks per display frame',
    (substeps) => {
      const source = clone(clip);
      const cfg = source.project.physicalModel!;
      cfg.substeps = substeps;
      const original = clone(source);
      const audit = validateMotion(sampler, source, undefined, undefined, {
        model: cfg,
        trace: true,
      });
      const validate = validateMotion(sampler, source);
      const gait = inspectGait(sampler, source);
      const spy = vi.spyOn(sampler, 'solve');
      try {
        const out = runOperations(source, sampler, [v, g, a, v, g]);
        expect(out.edited).toBe(false);
        expect(spy.mock.calls.length).toBeLessThanOrEqual(
          (substeps === 1 ? 2 : substeps) * source.project.end + 2,
        );
        expect(out.results).toEqual([
          { ...v, ...validate },
          { ...g, ...gait },
          { op: 'audit', ...audit },
          { ...v, ...validate },
          { ...g, ...gait },
        ]);
        expect(out.results[0]).not.toHaveProperty('physics.samples');
        expect(source).toEqual(original);
      } finally {
        spy.mockRestore();
      }
      const both = runOperations(source, sampler, [g, a]);
      expect(both.results).toEqual([
        { ...g, ...gait },
        { op: 'audit', ...audit },
      ]);
    },
    30000,
  );
  it('invalidates on intervening edits and keeps pose and audit scopes separate', () => {
    const r = runOperations(clip, sampler, [
      a,
      v,
      { op: 'key', frame: 12, controls: { hand_l: { grip: [0, 0, 0, 0, 0] } } },
      { op: 'validate', frame: 10 },
      a,
      { op: 'fix' },
      v,
      a,
    ]);
    expect(r.results[0]).toMatchObject({ ok: true });
    expect(r.results[3]).toMatchObject({ scope: 'pose', framesChecked: 1 });
    expect(r.results[3]).not.toHaveProperty('physics');
    expect(r.results[4]).toMatchObject({ ok: false, failures: [{ rule: 'openGrip', frame: 12 }] });
    expect(r.results[5]).toMatchObject({ ok: true, changes: [{ control: 'hand_l' }] });
    expect(r.results[7]).toMatchObject({ ok: true });
    expect(r.checked).toBe('clip');
    const other = runOperations(clip, sampler, [g, a, { op: 'rules', physics: { massKg: 85 } }, v]);
    expect(other.results[1]).toMatchObject({ physics: { totalKg: 80 } });
    expect(other.results[3]).toMatchObject({ physics: { totalKg: 90 } });
    expect(() => runOperations(clip, sampler, [g, { op: 'audit', trace: 'yes' }])).toThrow(
      /operations\[1\]: trace/,
    );
  }, 30000);
  it('never turns a normal validate into a physical audit or inherits an explicit timing profile', () => {
    const r = runOperations(fresh(), sampler, [
      v,
      a,
      v,
      { op: 'validate', motion: 'transition' },
      v,
    ]);
    expect(r.results[0]).not.toHaveProperty('physics');
    expect(r.results[1]).toHaveProperty('physics');
    expect(r.results[2]).not.toHaveProperty('physics');
    expect(r.results[3]).toHaveProperty('timing');
    expect(r.results[4]).not.toHaveProperty('timing');
    expect(r.ok).toBe(true);
  });
});

describe('pressure iteration skeleton', () => {
  it('matches each full solve exactly after changing hips, root heading, stretch and active hand mass', () => {
    const cfg = physicalSettings(sampler, clip, clip.project.physicalModel!);
    const rig = sampler.rig;
    const reduced = balanceRig(rig, cfg)!;
    const modes = { leg_l: 'ik', leg_r: 'ik', arm_l: 'fk', arm_r: 'fk' } as const;
    for (const frame of [1, 7.5, 16, 26.5]) {
      const inputs = sampler.solve(clip, frame);
      inputs.root.q = [0, Math.sin(0.87), 0, Math.cos(0.87)];
      const constraints = { foot_l: { stretch: frame === 16 } };
      rig.apply(inputs, modes, {}, false, constraints);
      const solve = reduced.capture(inputs);
      for (const dy of [-0.14, 0, 0.22, -0.07]) {
        const h = clone(inputs.hips);
        h.p[0] -= 0.023;
        h.p[1] -= 0.021;
        h.p[2] += dy;
        const v = { ...inputs, hips: h };
        rig.apply(v, modes, {}, false, constraints);
        const actual = new Observer(sampler, clip, cfg).capture(frame, v, false, solve(h));
        const expected = new Observer(sampler, clip, cfg).capture(frame, v, false);
        expect(actual).toEqual(expected);
      }
    }
    expect(balanceRig(rig, { ...cfg, payloads: [{ body: 'calf_l', massKg: 1 }] })).toBeUndefined();
    expect(
      balanceRig(rig, { ...cfg, contacts: [{ effector: 'hand_l', from: 0, to: 3 }] }),
    ).toBeUndefined();
  });
});

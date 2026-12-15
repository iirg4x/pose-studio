import { describe, expect, it } from 'vitest';
import { planWalk } from '../src/agent/planWalk';
import { footfalls } from '../src/agent/overgroundFeet';
import { contactPhase, stepClock } from '../src/agent/walkRhythm';
import { pressureInfluence } from '../src/agent/strikeBalance';
import { periodicSupport } from '../src/agent/periodicSupport';
import { supportMotion } from '../src/agent/drivenBalance';
import { continuousHandles } from '../src/agent/spline';
import type { Curve } from '../src/core/curves';

const rhythm = {
  seed: 23,
  variation: 0.74,
  favor: 'r' as const,
  pace: [0.98, 1.03, 1.08, 1.07, 1, 0.95, 0.92, 0.96],
};
const preview = { cycle: true, distance: 5.52, rhythm };

describe('footfall planning', () => {
  it('normalizes time, travel and padding exactly across a change of pace', () => {
    const a = planWalk(preview, 30, 129, 0.23);
    expect(a.operation).toMatchObject({ op: 'walk', drive: 'overground', steps: 8, cycle: true });
    expect(a.steps).toHaveLength(8);
    expect(new Set(a.steps.map((q) => q.land - q.lift)).size).toBeGreaterThan(1);
    expect(a.steps.every((q) => Math.abs(q.to[1] - 0.23) < 1e-10)).toBe(true);
    expect(planWalk(preview, 30, 129, 0.23)).toEqual(a);
    const b = planWalk({ ...preview, rhythm: { ...rhythm, seed: 24 } }, 30, 129, 0.23);
    expect(b.steps).not.toEqual(a.steps);
    const r = footfalls(a.operation, 30, 129, 0.23);
    const events = r.rhythm!.padded;
    for (let i = 0; i < events.length - 8; i++) {
      expect(events[i + 8].land - events[i].land).toBe(129);
      expect(events.slice(i + 1, i + 9).reduce((s, t) => s + t.length, 0)).toBeCloseTo(
        i < 6 ? 5.52 : 5.52 - events[14].length / 3 - (i === 7 ? events[7].length : 0),
        9,
      );
    }
    const first = stepClock(r.rhythm!, r.offset),
      last = stepClock(r.rhythm!, r.offset + 129);
    expect(last.step - first.step).toBeCloseTo(8, 10);
    expect(last.arm).toBeCloseTo(first.arm, 10);
    expect(last.effort).toBeCloseTo(first.effort, 10);
    expect(last.drive).toBeCloseTo(first.drive, 10);
    expect(planWalk({ distance: 5.52, cycle: true }, 30, 129, 0).steps).toHaveLength(8);
  });
  it('preserves the requested closing mark when starting and stopping', () => {
    const a = planWalk({ distance: 7.2, lead: 'r', rhythm: { seed: 87 } }, 30, 216, 0);
    expect(a.operation.steps).toBe(12);
    expect(a.steps[0].side).toBe('r');
    expect(a.steps.at(-1)!.to[2]).toBeCloseTo(7.272, 10);
    expect(a.steps.at(-2)!.to[2]).toBeCloseTo(7.272, 10);
    expect(a.steps.at(-1)!.land).toBeLessThan(216);
    for (let i = 1; i < a.steps.length; i++) {
      expect(a.steps[i].lift).toBeGreaterThan(a.steps[i - 1].land);
      expect(a.steps[i].land).toBeGreaterThan(a.steps[i].lift);
    }
  });
  it('rejects malformed input and impossible distances without clipping the request', () => {
    const bad = [
      { seed: -1 },
      { seed: 0.5 },
      { seed: null },
      { variation: 1.1 },
      { variation: NaN },
      { pace: [] },
      { pace: [1, 0, 1, 1, 1, 1, 1, 1] },
      { pace: 'fast' },
      { favor: 'both' },
      { armSwing: 0 },
      { other: 1 },
      null,
      [],
    ];
    for (const value of bad)
      expect(() =>
        planWalk({ ...preview, steps: 8, rhythm: value as never }, 30, 129, 0),
      ).toThrow();
    expect(() => planWalk({ ...preview, steps: 3 }, 30, 129, 0)).toThrow(/even/);
    expect(() => planWalk({ ...preview, steps: 6 }, 30, 96, 0)).toThrow();
    expect(() => planWalk({ distance: 60 }, 30, 48, 0)).toThrow(/distance/);
    expect(() => planWalk({ distance: 2 }, 10, 110, 0)).toThrow(/fps/);
    expect(() => planWalk({}, 30, 72, 0)).toThrow(/distance/);
  });
  it('keeps a continuous speed through unequal intervals and a linear clock through uniform ones', () => {
    const marks = [10, 23, 42, 61, 77].map((land) => ({ land }));
    for (let k = 1; k < marks.length - 1; k++) {
      const f = marks[k].land,
        h = 0.0001;
      const before = contactPhase(marks, k - 1, f - h),
        after = contactPhase(marks, k, f + h);
      expect((1 - before.phase) / h).toBeCloseTo(after.phase / h, 5);
      expect(before.span).toBeCloseTo(after.span, 5);
    }
    const even = [0, 15, 30, 45].map((land) => ({ land }));
    expect(contactPhase(even, 1, 20).phase).toBe(1 / 3);
  });
});

describe('dynamics across the seam', () => {
  it.each([true, false])(
    'matches a finite pressure perturbation in the support solution, loop=%s',
    (loop) => {
      const n = 64,
        hz = 60,
        kg = 74;
      const height = Array.from(
        { length: n + 1 },
        (_, i) => 0.97 + 0.018 * Math.cos((i * Math.PI * 2) / n),
      );
      const normal = height.map((_, i) => kg * (9.81 + 1.2 * Math.sin((i * Math.PI * 4) / n)));
      const rhs = normal.map((v, i) => v * (0.1 + (i * 1.37) / n));
      const run = (b: number[]) =>
        loop
          ? periodicSupport(height, normal, b, kg, hz, 1.37)
          : supportMotion(height, normal, b, kg, hz);
      const start = run(rhs);
      for (const index of [0, 14, 48, 63]) {
        const w = pressureInfluence(height, normal, kg, hz, index, loop);
        expect(w.length).toBe(loop ? n : n + 1);
        expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
        for (const j of [0, 9, 17, 63]) {
          const changed = rhs.slice();
          changed[j] += normal[j] * 0.001;
          if (!j && loop) changed[n] += normal[n] * 0.001;
          expect((run(changed)[index] - start[index]) / 0.001).toBeCloseTo(w[j], 8);
        }
      }
    },
  );
  it('ties both handle slopes at a translated loop seam and satisfies the periodic cubic equations', () => {
    const keys = [0, 1.22, 2, 2.85, 3.47, 4.98, 6].map((value, frame) => ({ value, frame }));
    const curve = { keys } as Curve;
    continuousHandles(curve, true);
    const velocity = curve.keys.map((q) => 3 * q.right![1]);
    expect(velocity[0]).toBe(velocity.at(-1));
    for (let i = 0; i < 6; i++) {
      const left = i ? keys[i - 1].value : keys[5].value - 6;
      expect(velocity[(i + 5) % 6] + 4 * velocity[i] + velocity[i + 1]).toBeCloseTo(
        3 * (keys[i + 1].value - left),
        10,
      );
    }
  });
});

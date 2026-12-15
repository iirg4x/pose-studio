import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { footwork, landingMotion, passingClearance } from '../src/agent/footwork';

const heel = { clearance: 0.025, patch: 'heel' as const };
const toe = { clearance: 0.033, patch: 'toe' as const };
describe('timing across heel contact and toe release', () => {
  it('selects the lowest supported shoe point inside the passing window and wraps frames', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      frame: i / 2,
      l: heel,
      r: toe as typeof toe | typeof heel,
    }));
    rows[20].r = { clearance: 0, patch: 'heel' };
    rows[4].r = { clearance: 0.009212, patch: 'toe' };
    rows[5].r = { clearance: 0.001, patch: 'toe' };
    expect(passingClearance(rows, 'r', 10, 15, 2)).toEqual({ frame: 2, mm: 9.212, patch: 'toe' });
    expect(passingClearance(rows, 'l', 10, 15, 2)).toEqual({ frame: 11, mm: 25, patch: 'heel' });
    expect(passingClearance(rows, 'r', -2, 3, 2)).toEqual({ frame: 2, mm: 9.212, patch: 'toe' });
    expect(passingClearance(rows, 'r', 10, 10.5, 2)).toBeNull();
  });
  it('uses translated neighbours at a loop join and no invented pre-roll on a finite step', () => {
    const rows = Array.from({ length: 61 }, (_, i) => {
      const kneePoint = new Vector3(0, 0, i / 60),
        anklePoint = new Vector3(0, 0, i / 60);
      const foot = { kneePoint, anklePoint };
      return { frame: i / 2, l: foot, r: foot };
    });
    expect(landingMotion(rows, 'r', 0, 30, 2, new Vector3(0, 0, 1))).toMatchObject({
      sampleHz: 60,
      samples: 11,
      knee: { mps2: 0 },
      ankle: { mps2: 0 },
    });
    rows[59].l.kneePoint.y = 0.001;
    expect(landingMotion(rows, 'l', 0, 30, 2, new Vector3(0, 0, 1))?.knee).toEqual({
      frame: 29.5,
      mps2: 7.2,
    });
    expect(landingMotion(rows, 'l', 0, 30, 2)).toMatchObject({ samples: 5, knee: { mps2: 0 } });
  });
  it('subtracts the static shoe offset, finds a short knee catch and skips population cues under load', () => {
    const series = Array.from({ length: 101 }, (_, i) => ({
      frame: i * 0.4,
      knee: 10 + Math.min(10, i),
      shank: 21 - 0.5 * i,
      height: 0,
      footAngle: 12 + (i === 50 ? 18 : 0),
      ankle: 85 + (i === 70 ? 132 : 0),
    }));
    series[4].knee = 23;
    series[5].knee = 22;
    const stride = { side: 'r' as const, from: 0, to: 40, series, clearance: null };
    const result = footwork([stride], false);
    const x = result.observations[0];
    expect(x.push.footDeg).toBeCloseTo(18);
    expect(x.release.ankleRiseMm).toBe(0);
    expect(x.swing).toMatchObject({ pct: 70, ankleRiseMm: 132, frame: 28 });
    expect(x.peakYield).toEqual({ from: 0.8, to: 1.6, changeDeg: 11 });
    expect(x.reversal.frame).toBeCloseTo(2.4);
    expect(x.reversal.totalDeg).toBe(7);
    expect(x.cues.map((q) => q.metric)).toContain('peakYield');
    expect(x.cues.map((q) => q.metric)).toContain('reversal');
    const loaded = footwork([stride], true);
    expect(loaded.reference).toBeNull();
    expect(loaded.observations[0]).toEqual({ ...x, cues: [] });
    expect(footwork([], false).observations).toEqual([]);
  });
});

import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { distribute } from '../src/agent/contactForces';
import { soleSeparation } from '../src/agent/footPlacement';
import { rollPhase } from '../src/agent/footRoll';
import { acceptFirstStep, openingRotation } from '../src/agent/gaitInitiation';
import { footContacts, startOfWalk } from '../src/agent/startOfWalk';
import type { Contact } from '../src/agent/physicalModel';

const p = (x: number, z: number, y = 0) => new Vector3(x, y, z);
const square = (x: number, z: number, y = 0) => [
  p(x, z, y),
  p(x + 1, z, y),
  p(x + 1, z + 1, y),
  p(x, z + 1, y),
];

describe('contact geometry in motion', () => {
  it('absorbs the first step without injecting vertical impulse or shifting the next step', () => {
    for (const hz of [40, 48, 60, 72, 90, 96, 120, 180, 240]) {
      const rows = Array.from({ length: 2 * hz + 1 }, () => ({ dip: 0 }));
      const accel = rows.map(() => 0);
      acceptFirstStep(rows, accel, hz, Math.round(hz * 1.16), hz, 1);
      const dips = rows.map((q) => q.dip);
      expect(Math.max(...dips)).toBeCloseTo(0.004, 4);
      expect(dips.indexOf(Math.max(...dips))).toBeGreaterThan(hz);
      expect(accel.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 10);
      expect(accel.reduce((a, b, i) => a + (b * i) / hz, 0)).toBeCloseTo(0, 10);
      for (let i = 1; i < accel.length - 1; i++)
        expect(accel[i]).toBeCloseTo((2 * dips[i] - dips[i + 1] - dips[i - 1]) * hz ** 2, 10);
      expect(dips[0]).toBe(0);
      expect(dips.at(-1)).toBe(0);
    }
  });
  it('mirrors the shoulder and pelvic rotations and eases out by the next contact', () => {
    for (const phase of [0, 0.25, 0.5, 0.9, 1, 1.3, 1.5, 2]) {
      const left = openingRotation(true, phase, 1),
        right = openingRotation(false, phase, 0.5);
      for (const k of Object.keys(left) as (keyof typeof left)[]) {
        expect(left[k] + 2 * right[k]).toBeCloseTo(0, 10);
        if (phase === 0 || phase === 2) expect(left[k]).toBeCloseTo(0, 10);
      }
    }
  });
  it('distinguishes a diagonal miss, projected overlap, containment, edge crossing and a touch', () => {
    const a = square(0, 0),
      b = square(1.3, 1.4, 3);
    expect(soleSeparation(a, b)).toBeCloseTo(0.5, 12);
    expect(soleSeparation(b, a)).toBeCloseTo(0.5, 12);
    expect(soleSeparation(a, square(1, 0))).toBeCloseTo(0, 12);
    expect(soleSeparation(a, square(0.6, 0.2, 3).reverse())).toBeCloseTo(-0.4, 12);
    const short = square(0, 0).map((q) => q.multiplyScalar(0.2).add(p(0.4, 0.4)));
    expect(soleSeparation(a, short)).toBeCloseTo(-0.6, 12);
    const cross = [p(-1, 0.4), p(2, 0.4), p(-1, 0.6), p(2, 0.6)];
    expect(soleSeparation(a, cross)).toBeCloseTo(-0.6, 12);
    expect(soleSeparation(a, [])).toBeNull();
    expect(a).toEqual(square(0, 0));
  });
  it('matches the physical roll speed across an uneven double support', () => {
    for (const [a, b, c] of [
      [0, 13, 18],
      [6, 10, 20],
      [4, 9, 14],
    ]) {
      expect(rollPhase(a, a, b, c)).toBe(0);
      expect(rollPhase(b, a, b, c)).toBe(0.5);
      expect(rollPhase(c, a, b, c)).toBe(1);
      const dt = 1e-6;
      const left = (0.5 - rollPhase(b - dt, a, b, c)) / dt;
      const right = (rollPhase(b + dt, a, b, c) - 0.5) / dt;
      expect(left).toBeCloseTo(right, 6);
      expect(left).toBeCloseTo(1 / (c - a), 6);
      for (let i = a; i < c; i++)
        expect(rollPhase(i, a, b, c)).toBeLessThan(rollPhase(i + 1, a, b, c));
    }
  });
  it('joins distributed rolling contacts without consuming a hand grip or changing the saved array', () => {
    const contacts: Contact[] = [
      { effector: 'foot_l', from: 25, to: 45 },
      { effector: 'hand_r', from: 0, to: 60, relativeTo: 'prop:box' },
      { effector: 'foot_l', from: 0, to: 7, patch: 'sole' },
      { effector: 'foot_r', from: 0, to: 30 },
      { effector: 'foot_l', from: 8, to: 13, patch: 'toe' },
      { effector: 'foot_r', from: 42, to: 60 },
    ];
    expect(footContacts(contacts).l).toEqual([
      { from: 0, to: 13 },
      { from: 25, to: 45 },
    ]);
    expect(startOfWalk(contacts, false, 30, 60)).toEqual({
      side: 'l',
      lift: 13,
      land: 25,
      otherLift: 30,
      otherLand: 42,
      from: 0,
      to: 49,
    });
    expect(contacts[0].from).toBe(25);
    expect(contacts[2].to).toBe(7);
    expect(startOfWalk(contacts, true, 30, 60)).toBeUndefined();
    expect(startOfWalk(contacts.slice(0, -1), false, 30, 60)).toBeUndefined();
    expect(
      startOfWalk([{ ...contacts[0], to: 35 }, ...contacts.slice(1)], false, 30, 60),
    ).toBeUndefined();
  });
});

describe('compressive shear during double support', () => {
  it('estimates simultaneous braking and propulsion without changing the total wrench', () => {
    const points = { l: [p(0.1, 0.3)], r: [p(-0.1, -0.3)] };
    const w = { cop: p(0, 0), force: p(0, 0, 800), yaw: 0 };
    const base = distribute(points, w, 0.8);
    const q = distribute(points, w, 0.8, 0, 1);
    expect(q.status).toBe('solved');
    expect(q.shearModel).toBe('compressive');
    expect(q.feet.map((f) => f.fraction)).toEqual(base.feet.map((f) => f.fraction));
    expect(q.feet[0].forceN[2]).toBeCloseTo(-120, 3);
    expect(q.feet[1].forceN[2]).toBeCloseTo(120, 3);
    expect(q.forceErrorN).toBeLessThan(0.001);
    expect(q.momentErrorNm).toBeLessThan(0.001);
    expect(base.feet[0].forceN[2]).toBeCloseTo(0, 3);
    const half = distribute(points, w, 0.8, 0, 1, 0.5);
    expect(half.feet[0].forceN[2]).toBeCloseTo(-60, 3);
    expect(half.feet[1].forceN[2]).toBeCloseTo(60, 3);
    expect(half.momentErrorNm).toBeLessThan(0.001);
    expect(distribute(points, w, 0.8, 0, 1, 0).feet).toEqual(base.feet);
    expect(distribute(points, w, 0.8, 0, 1, 2).feet).toEqual(q.feet);
  });
  it('projects to the friction disks or falls back to a feasible split and never rescues a rejected wrench', () => {
    const points = { l: [p(0.06, 0.32), p(0.1, 0.29)], r: [p(-0.06, -0.32), p(-0.1, -0.29)] };
    const w = { cop: p(0, 0), force: p(14, 24, 710), yaw: 4 };
    for (const mu of [0.1, 0.25, 0.65]) {
      const d = distribute(points, w, mu, 0, 0.87);
      expect(d.status).toBe('solved');
      expect(d.forceErrorN).toBeLessThan(0.001);
      expect(d.momentErrorNm).toBeLessThan(0.001);
      for (const {
        forceN: [x, y, z],
      } of d.feet)
        expect(Math.hypot(x, z)).toBeLessThanOrEqual(y * mu + 1e-5);
    }
    const invalid = distribute(points, { ...w, force: p(400, 0, 10) }, 0.3, 0, 0.95);
    expect(invalid.status).toBe('infeasible');
    expect(invalid.feet).toHaveLength(0);
    expect(invalid.shearModel).toBeNull();
  });
});

import { describe, it, expect } from 'vitest';
import { MathUtils } from 'three';
import { doorMotion, leverArm, spindleInset, type Door } from '../src/agent/doorMotion';

const door: Door = {
  side: 'r',
  hinge: [0.55, 0, 0.5],
  widthM: 0.95,
  massKg: 17,
  handleHeightM: 1.085,
  openDeg: 84,
  dampingPerS: 0.8,
  latchDeg: 22,
  touch: 23,
  unlock: 31,
  release: 45,
};
const fps = 30;
describe('driven and released hinge', () => {
  it('satisfies the moment balance while pushing and coasting, including at release', () => {
    const law = doorMotion(door, fps);
    expect(law.inertia).toBeCloseTo((door.massKg * door.widthM ** 2) / 3, 9);
    const df = 0.0001;
    for (const f of [32.22, 35, 37.5, 43, 45, 48, 68, 85, 99]) {
      const before = law.sample(f - df),
        q = law.sample(f),
        after = law.sample(f + df);
      const alpha = (fps * (after.speed - before.speed)) / (2 * df);
      const velocity = (fps * (after.angle - before.angle)) / (2 * df);
      expect(velocity).toBeCloseTo(q.speed, 7);
      expect(law.inertia * alpha + law.dryNm + law.dampingNms * q.speed).toBeCloseTo(q.torqueNm, 6);
      expect(q.torqueNm).toBeCloseTo(
        q.pushN * (door.widthM - spindleInset - leverArm * Math.cos(q.latch)),
        8,
      );
      expect(q.downN * leverArm * Math.cos(q.latch)).toBeCloseTo(law.latchSpring * q.latch, 8);
      if (f >= door.release) expect(q.reaction.length()).toBe(0);
    }
    expect(law.sample(door.touch - 1).angle).toBe(0);
    expect(law.sample(door.unlock).angle).toBe(0);
    expect(law.sample(door.unlock).latch).toBeCloseTo(MathUtils.degToRad(22), 9);
    const released = law.sample(door.release),
      final = law.sample(law.stopFrame + 10);
    expect(released.speed).toBeGreaterThan(1);
    expect(released.angle).toBeLessThan(final.angle);
    expect(final.speed).toBe(0);
    expect(final.angle).toBeCloseTo(MathUtils.degToRad(door.openDeg), 9);
  });
  it('mirrors the handle and reaction, and charges a heavier leaf more for the same motion', () => {
    const law = doorMotion(door, fps);
    const opposite = doorMotion({ ...door, side: 'l', hinge: [-0.55, 0, 0.5] }, fps);
    const heavy = doorMotion({ ...door, massKg: 34 }, fps);
    for (const f of [17, 27, 31, 34.4, 38, 44, 48, 65.5, 125]) {
      const q = law.sample(f),
        left = opposite.sample(f),
        other = heavy.sample(f);
      expect(left.center.toArray()).toEqual([-q.center.x, q.center.y, q.center.z]);
      expect(left.reaction.x).toBeCloseTo(-q.reaction.x, 8);
      expect(left.reaction.y).toBeCloseTo(q.reaction.y, 8);
      expect(left.reaction.z).toBeCloseTo(q.reaction.z, 8);
      expect(other.angle).toEqual(q.angle);
      expect(other.pushN).toBeCloseTo(q.pushN * 2, 8);
      expect(other.downN).toBeCloseTo(q.downN, 8);
    }
  });
});

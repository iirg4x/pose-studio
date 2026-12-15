import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ballistic, pressurePath, reaction, type BodyState } from '../src/agent/centroidal';
import {
  hull,
  obstacleDistance,
  pressureMargin,
  segmentDistance,
} from '../src/agent/contactGeometry';
import { continuousHandles } from '../src/agent/spline';
import type { Curve } from '../src/core/curves';
import { distribute } from '../src/agent/contactForces';

const v = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const scene = { totalKg: 75, gravityMps2: 9.81, floorY: 0 };
const point = (p: Vector3, r = v()): BodyState => ({
  com: p,
  segments: [{ id: 'test', kg: 75, center: p, radius: r }],
  loads: [],
});

describe('inertial, Y-up contact mechanics', () => {
  it('places the pressure point under a stationary mass at an arbitrary floor height', () => {
    const b = point(v(-9.5, 4, 100));
    const w = reaction(b, b, b, 30, { ...scene, floorY: 3 });
    expect(w.force.toArray()).toEqual([0, 735.75, 0]);
    expect(w.normal).toBeCloseTo(1, 10);
    expect(w.cop?.toArray()).toEqual([-9.5, 3, 100]);
    expect(w.friction).toBe(0);
    expect(w.yaw).toBe(0);
  });
  it('includes the application height, direction and free torque of an external load', () => {
    const b = point(v(3, 1, 4));
    b.loads.push({ point: v(3, 1.5, 4), force: v(100, -20, 0), torque: v(0, 7, 0) });
    const w = reaction(b, b, b, 60, scene);
    expect(w.force.toArray()).toEqual([-100, 755.75, 0]);
    expect(w.cop!.x).toBeCloseTo(3 + 150 / 755.75, 10);
    expect(w.cop!.z).toBeCloseTo(4, 10);
    expect(w.friction).toBeCloseTo(100 / 755.75, 10);
    expect(w.yaw).toBeCloseTo(-7, 10);
  });
  it('distinguishes transverse limb inertia from pure point translation', () => {
    const b = point(v(0, 1), v(0.1));
    const c = point(v(0, 1), v(0.1, 0.01));
    const w = reaction(b, b, c, 10, scene);
    expect(w.angularResidual.z).toBeCloseTo(7.5);
    expect(w.cop!.x).toBeCloseTo(7.5 / 735.75);
  });
  it.each([24, 30, 60, 120])('has no reaction for unassisted flight at %i Hz', (hz) => {
    const p = (t: number) => point(ballistic(v(1, 1, 3), v(-4, 2, 4), 1, t, scene.gravityMps2));
    const w = reaction(p(0.5 - 1 / hz), p(0.5), p(0.5 + 1 / hz), hz, scene);
    expect(w.flightResidual).toBeLessThan(1e-9);
    expect(w.cop).toBeNull();
    expect(w.friction).toBeNull();
    expect(w.acceleration.y).toBeCloseTo(-9.81, 9);
  });
  it('recovers the requested pressure path including the two boundary equations', () => {
    const target = [0, 0, 0.2, 0.22, 0.17, 0.16, 0.13],
      h = target.map((_, i) => 0.9 + 0.02 * i);
    const vertical = [9, 10, 11, 12, 9, 8, 10],
      fps = 30;
    const x = pressurePath(target, h, vertical, fps);
    for (let i = 0; i < x.length; i++) {
      const acc = ((x[i - 1] ?? x[i]) - 2 * x[i] + (x[i + 1] ?? x[i])) * fps ** 2;
      expect(x[i] - (h[i] * acc) / vertical[i]).toBeCloseTo(target[i], 10);
    }
    expect(() => pressurePath([0], [1], [0], fps)).toThrow();
  });
  it('fits continuous speed and acceleration across Bezier keys without changing keyed values', () => {
    const values = [0, 3, 2.5, 3, 0, -2, 0];
    const curve: Curve = {
      keys: values.map((value, frame) => ({
        frame,
        value,
        interpolation: 'bezier',
        handle: 'auto',
      })),
      modifiers: [],
    };
    continuousHandles(curve);
    expect(curve.keys.map((k) => k.value)).toEqual(values);
    const slope = curve.keys.map((k) => 3 * k.right![1]);
    for (let i = 1; i < slope.length - 1; i++) {
      expect(-3 * curve.keys[i].left![1]).toBeCloseTo(slope[i], 10);
      expect(slope[i - 1] + 4 * slope[i] + slope[i + 1]).toBeCloseTo(
        3 * (values[i + 1] - values[i - 1]),
        10,
      );
    }
  });
});
describe('point contact force distribution', () => {
  const line = { l: [v(-1)], r: [v(1)] };
  it('balances the force, pressure and yaw with unilateral forces inside both friction cones', () => {
    const distribution = distribute(line, { force: v(0, 100, 0), cop: v(), yaw: 20 }, 0.8);
    expect(distribution.status).toBe('solved');
    expect(distribution.feet).toHaveLength(2);
    expect(distribution.feet[0].forceN).toEqual([0, 50, 10]);
    expect(distribution.feet[1].forceN).toEqual([0, 50, -10]);
    expect(distribution.momentErrorNm).toBeLessThan(0.0001);
    expect(distribution.forceErrorN).toBeLessThan(0.0001);
  });
  it('proves an impossible twist with legal net shear and a pressure point on the edge', () => {
    const edge = distribute(line, { force: v(0, 100, 0), cop: v(1), yaw: 20 }, 0.8, 0.005);
    expect(edge.status).toBe('infeasible');
    expect(edge.feet).toHaveLength(0);
    expect(edge.separation).toBeGreaterThan(0);
    const zero = distribute(line, { force: v(1, 100, 0), cop: v(), yaw: 0 }, 0);
    expect(zero.status).toBe('infeasible');
    expect(distribute(line, { force: v(0, 100, 0), cop: v(), yaw: 0 }, 0).status).toBe('solved');
  });
});
describe('contact geometry', () => {
  it('projects pressure to an ordered hull and distinguishes point, line and empty support', () => {
    const polygon = hull([v(1), v(0, 0, 1), v(1, 0, 1), v(0.5, 0, 0.5), v(), v()]);
    expect(polygon).toHaveLength(4);
    expect(pressureMargin(v(0.5, 0, 0.5), polygon)?.margin).toBeCloseTo(0.5);
    expect(pressureMargin(v(2, 0, 0.4), polygon)?.projected.toArray()).toEqual([1, 0, 0.4]);
    expect(pressureMargin(v(0.3), [v(), v(1)])?.margin).toBeCloseTo(0);
    expect(pressureMargin(v(0.3), [v()])?.margin).toBeCloseTo(-0.3);
    expect(pressureMargin(v(0.3), [])).toBeNull();
  });
  it('checks finite skew, crossing, parallel and zero-length segments, spheres and boxes', () => {
    expect(segmentDistance(v(-1), v(1), v(0, -1), v(0, 1))).toBeCloseTo(0);
    expect(segmentDistance(v(-1), v(1), v(0, -1, 3), v(0, 1, 3))).toBeCloseTo(3);
    expect(segmentDistance(v(), v(1), v(2, 1), v(3, 1))).toBeCloseTo(Math.SQRT2);
    expect(segmentDistance(v(), v(), v(2, 1), v(2, 1))).toBeCloseTo(Math.sqrt(5));
    const box = { name: 'door', min: [0, 0, 0], max: [1, 1, 1] } as const;
    const cube = {
      name: box.name,
      min: [...box.min] as [number, number, number],
      max: [...box.max] as [number, number, number],
    };
    expect(obstacleDistance(v(-1, 0.5, 0.5), v(2, 0.5, 0.5), cube)).toBe(0);
    expect(obstacleDistance(v(-1, -1, 2), v(-1, 2, 2), cube)).toBeCloseTo(Math.SQRT2);
    expect(
      obstacleDistance(v(-1, 1), v(2, 1), { name: 'ball', center: [0, 0, 0], radius: 0.45 }),
    ).toBeCloseTo(0.55);
  });
});

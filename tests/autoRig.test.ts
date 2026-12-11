import { describe, it, expect } from 'vitest';
import { BoxGeometry, SphereGeometry } from 'three';
import type { BufferGeometry } from 'three';
import { autoRig } from '../src/rig/autoRig';
import type { Joint } from '../src/rig/types';

function mesh(...objects: BufferGeometry[]): [Float32Array, Uint32Array] {
  const p: number[] = [],
    t: number[] = [];
  for (const g of objects) {
    const base = p.length / 3;
    for (const i of g.index!.array) t.push(base + i);
    for (const x of g.getAttribute('position').array) p.push(x);
  }
  return [new Float32Array(p), new Uint32Array(t)];
}

function check(joints: Joint[]) {
  expect(joints.length).toBeGreaterThan(1);
  expect(joints.length).toBeLessThanOrEqual(40);
  expect(joints[0].parent).toBe(-1);
  expect(new Set(joints.map((j) => j.name)).size).toBe(joints.length);
  joints.forEach(({ parent, position }, index) => {
    expect(position.every(Number.isFinite)).toBe(true);
    if (index === 0) return;
    expect(parent).toBeGreaterThanOrEqual(0);
    expect(parent).toBeLessThan(index);
    expect(position).not.toEqual(joints[parent].position);
  });
}

describe('mesh-driven rig suggestions', () => {
  it('finds branches on an object with no human landmarks', () => {
    const cross = mesh(new BoxGeometry(2, 0.22, 0.22), new BoxGeometry(0.22, 0.22, 2));
    const rig = autoRig(...cross, 'auto');
    check(rig);
    expect(rig).toEqual(autoRig(...cross, 'auto'));
    for (const axis of [0, 2])
      for (const direction of [1, -1]) {
        expect(rig.some((j) => j.position[axis] * direction > 0.8)).toBe(true);
      }
  });
  it('uses the major axis and follows a tilted shaft through successive slices', () => {
    const rig = autoRig(
      ...mesh(new BoxGeometry(0.16, 0.16, 2).rotateX(0.4).translate(2, 2, 0)),
      'chain',
    );
    check(rig);
    expect(rig[0].position[2]).toBeLessThan(-0.73);
    expect(rig.at(-1)!.position[2]).toBeGreaterThan(0.73);
    expect(rig[0].position[1] - rig.at(-1)!.position[1]).toBeGreaterThan(0.6);
    for (const j of rig) expect(j.position[0]).toBeCloseTo(2, 2);
  });
  it('attaches substantial disconnected parts but ignores isolated specks', () => {
    const parts = mesh(
      new BoxGeometry(0.4, 1.3, 0.4),
      new BoxGeometry(0.3, 0.3, 0.3).translate(0.7, 0, 0),
      new BoxGeometry(0.005, 0.005, 0.005).translate(-0.7, 0, 0),
    );
    const rig = autoRig(...parts, 'auto');
    check(rig);
    expect(rig.some((j) => j.position[0] > 0.55)).toBe(true);
    expect(rig.every((j) => j.position[0] > -0.5)).toBe(true);
  });
  it('keeps a simple sphere editable without spurious branches', () => {
    const rig = autoRig(...mesh(new SphereGeometry(1, 32, 20)), 'auto');
    check(rig);
    expect(rig.length).toBeLessThanOrEqual(12);
  });
  it('orients a quadruped along its long horizontal axis and fits four paws', () => {
    const rig = autoRig(...mesh(new BoxGeometry(2, 0.6, 0.42).translate(0, 0.4, 0)), 'quadruped');
    check(rig);
    const tips = rig.filter((j) => j.name.endsWith('paw'));
    expect(tips.length).toBe(4);
    expect(tips.every((j) => j.position[1] < 0.23)).toBe(true);
    expect(rig.find((j) => j.name === 'Head')!.position[0]).toBeGreaterThan(0.45);
  });
  it('fits a biped with opposed arm and leg chains', () => {
    const rig = autoRig(...mesh(new BoxGeometry(1, 1.9, 0.25).translate(0, 0.95, 0)), 'biped');
    check(rig);
    expect(rig.find((j) => j.name === 'Left hand')!.position[0]).toBeGreaterThan(0.37);
    expect(rig.find((j) => j.name === 'Right ankle')!.position[0]).toBeLessThan(0);
  });
  it('rejects invalid triangle indices', () => {
    expect(() =>
      autoRig(new Float32Array([1, 2, 3, 4, 5, 6]), new Uint32Array([0, 1, 2]), 'auto'),
    ).toThrow();
  });
});

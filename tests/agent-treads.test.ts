import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { distribute } from '../src/agent/contactForces';
import { pressureMargin } from '../src/agent/contactGeometry';
import { stairBoxes, surfaceAt } from '../src/agent/treads';

describe('support at different heights', () => {
  it('resolves unequal lateral shear and the moment of the vertical separation', () => {
    const a = new Vector3(-0.09, 0.09, 0.1),
      b = new Vector3(0.09, 0.265, 0.42);
    const f = new Vector3(54, 270, 43),
      g = new Vector3(-20, 440, -32);
    const force = f.clone().add(g);
    const moment = a.clone().cross(f).add(b.clone().cross(g));
    for (const height of [0, 0.173, 0.51]) {
      const cop = new Vector3(
        (moment.z + height * force.x) / force.y,
        height,
        (-moment.x + height * force.z) / force.y,
      );
      const yaw = moment.y - cop.clone().cross(force).y;
      const result = distribute({ l: [a], r: [b] }, { force, cop, yaw }, 0.65, 0, 0.94);
      expect(result.status).toBe('solved');
      expect(result.feet).toHaveLength(2);
      expect(result.momentErrorNm).toBeLessThan(0.0001);
      expect(result.forceErrorN).toBeLessThan(0.0002);
      expect(result.shearModel).toBe('feasible');
    }
  });
  it('rejects an impossible overturning moment', () => {
    const result = distribute(
      { l: [new Vector3(-0.1, 0, 0)], r: [new Vector3(0.1, 0.2, 0)] },
      {
        force: new Vector3(0, 700, 0),
        cop: new Vector3(0, 0.1, 0.3),
        yaw: 0,
      },
      0.5,
    );
    expect(result.status).toBe('infeasible');
  });
  it('uses horizontal margins and finite steps with a deeper top landing', () => {
    const stairs = stairBoxes(
      {
        prop: 'prop:staircase',
        startZ: 0.15,
        riseM: 0.17,
        runM: 0.31,
        widthM: 1.2,
        count: 3,
        landingM: 0.9,
      },
      0.1,
    );
    expect(surfaceAt(stairs, 0.1, 0.1, 0.46)).toBeCloseTo(0.44);
    expect(surfaceAt(stairs, 0.1, 0.1, 1.49)).toBeCloseTo(0.61);
    expect(surfaceAt(stairs, 0.1, 0.1, 1.72)).toBe(0.1);
    expect(surfaceAt(stairs, 0.1, -0.605, 1.49)).toBe(0.1);
    const patch = [new Vector3(0, 0, 0), new Vector3(0, 0.17, 0.4)];
    expect(pressureMargin(new Vector3(0.002, 0.06, 0.34), patch)?.margin).toBeCloseTo(-0.002, 6);
  });
});

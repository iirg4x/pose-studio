import { Bone, PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { blankProject } from '../src/core/assets';
import { pickBodyHandle } from '../src/scene/bodyHandles';
import type { MannyRig } from '../src/scene/rig';

function viewport() {
  const camera = new PerspectiveCamera(90, 1, 0.1, 100);
  camera.updateMatrixWorld(true);
  const bones = new Map<string, Bone>();
  const place = (name: string, x: number, y: number, z = -2) => {
    const b = new Bone();
    b.position.set(x, y, z);
    b.updateMatrixWorld(true);
    bones.set(name, b);
  };
  place('hand_l', 0.4, 0.4);
  place('middle_02_l', 0.8, 0.4);
  place('foot_l', 0.4, -0.8);
  place('ball_l', 0.68, -0.8);
  place('pelvis', 0, 0);
  const project = blankProject();
  return {
    place,
    project,
    pick: (x: number, y: number, touch = false, hidden = '') =>
      pickBodyHandle(
        project,
        0,
        { bones } as MannyRig,
        camera,
        1000,
        1000,
        x,
        y,
        (id) => id !== hidden,
        touch,
      )?.id,
  };
}

describe('Direct Manny handles', () => {
  it('uses visible FK or IK controls over the palm, sole and pelvis', () => {
    const { pick, project } = viewport();
    expect(pick(660, 400)).toBe('wrist_l');
    expect(pick(650, 700)).toBe('ankle_l');
    expect(pick(500, 500)).toBe('hips');
    project.limbModes = undefined;
    expect(pick(660, 400)).toBe('hand_l');
    expect(pick(650, 700)).toBe('foot_l');
    expect(pick(660, 400, false, 'hand_l')).toBeUndefined();
  });
  it('uses extra touch tolerance while leaving empty space free for orbit', () => {
    const { pick } = viewport();
    expect(pick(660, 420)).toBeUndefined();
    expect(pick(660, 420, true)).toBe('wrist_l');
    expect(pick(660, 450, true)).toBeUndefined();
  });
  it('prefers the closer overlapping joint and rejects joints behind the view', () => {
    const { place, pick } = viewport();
    place('hand_r', 0.2, 0.2, -1);
    expect(pick(600, 400)).toBe('wrist_r');
    place('hand_r', -0.2, -0.2, 1);
    expect(pick(600, 400)).toBe('wrist_l');
  });
});

import { beforeAll, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import { Quaternion, Vector3 } from 'three';
import { blankProject } from '../src/core/assets';
import { evaluate, limbMode, matrix, pose, putKey } from '../src/core/model';
import type { ControlId, Project, Pose, V3 } from '../src/core/model';
import { matchLimb } from '../src/core/rigMatching';
import { StudioStore } from '../src/core/store';
import { captureMannyFollow, canFollowManny, isMannyDriver } from '../src/scene/mannyFollow';
import { MannyRig } from '../src/scene/rig';
import { rigLoader } from './rig-loader';

let rig: MannyRig;
const limbs = ['arm_l', 'arm_r', 'leg_l', 'leg_r'] as const;
type Drafts = Partial<Record<ControlId, Pose>>;
const at = (id: ControlId) => rig.bodyBone(id).getWorldPosition(new Vector3());
const rot = (id: ControlId) => rig.bodyBone(id).getWorldQuaternion(new Quaternion()).normalize();
beforeAll(async () => {
  const bytes = await fs.readFile('public/assets/manny.glb');
  const glb = await rigLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    '',
  );
  rig = new MannyRig(glb.scene);
});

function apply(project: Project, drafts: Drafts = {}) {
  rig.apply(
    evaluate(project, 0, drafts),
    Object.fromEntries(limbs.map((id) => [id, limbMode(project, id, 0)])),
  );
}

function fresh(ik = false) {
  let project = blankProject(rig.restControls);
  apply(project);
  if (ik) {
    for (const limb of limbs) project = matchLimb(project, 0, limb, 'ik', rig);
    apply(project);
  }
  return project;
}

function capture(project: Project, id: ControlId, drafts: Drafts = {}) {
  const follow = captureMannyFollow(rig, project, 0, drafts, id)!;
  const marker = /^(foot|hand)_/.test(id)
    ? matrix(evaluate(project, 0, drafts)[id])
    : rig.bodyBone(id).matrixWorld.clone();
  const origin = new Vector3().setFromMatrixPosition(marker);
  return (offset: V3) => {
    const goal = origin.clone().add(new Vector3(...offset));
    const result = follow.solve(marker.clone().setPosition(goal));
    apply(project, { ...drafts, ...result });
    return { goal, result };
  };
}

function snapshot() {
  const before = new Map([...rig.bones].map(([name, b]) => [name, b.position.clone()]));
  const ankle = (id: 'ankle_l' | 'ankle_r') => ({ id, p: at(id), q: rot(id) });
  const contacts = [ankle('ankle_l'), ankle('ankle_r')];
  return (moving?: ControlId) => {
    for (const { id, p, q } of contacts) {
      if (id === moving) continue;
      expect(at(id).distanceTo(p), id + ' position').toBeLessThan(2e-5);
      expect(rot(id).angleTo(q), id + ' rotation').toBeLessThan(2e-5);
    }
    for (const [name, b] of rig.bones) {
      if (name === 'pelvis' || name.startsWith('ik_')) continue;
      expect(b.position.distanceTo(before.get(name)!), name).toBeLessThan(1e-6);
    }
  };
}

for (const ik of [false, true]) {
  const mode = ik ? 'IK' : 'FK';
  const left = ik ? 'hand_l' : 'wrist_l';
  it(mode + ' left reach recruits the shoulder, spine, hips and both knees on manny.glb', () => {
    const p = fresh(ik);
    const verify = snapshot();
    const points = (['upperarm_l', 'wrist_r', 'hips', 'shin_l', 'shin_r'] as const).map(
      (id) => [id, at(id)] as const,
    );
    const shoulder = rot('spine_05'),
      head = rot('head');
    const { goal, result } = capture(p, left)([-0.1, 0.25, 0.6]);
    expect(at(left).distanceTo(goal)).toBeLessThan(1e-4);
    expect(rot('spine_05').angleTo(shoulder)).toBeGreaterThan(0.3);
    expect(rot('head').angleTo(head)).toBeLessThan(rot('spine_05').angleTo(shoulder));
    for (const [id, point] of points) expect(at(id).distanceTo(point), id).toBeGreaterThan(0.02);
    for (const id of [
      'spine_01',
      'spine_02',
      'chest',
      'spine_04',
      'spine_05',
      'shoulder_l',
    ] as const) {
      const angle = new Quaternion(...result[id]!.q).angleTo(new Quaternion());
      expect(angle, id).toBeGreaterThan(0.03);
      expect(angle, id).toBeLessThan(0.57);
    }
    verify();
    const store = new StudioStore();
    store.patch({ project: p, selected: left, frame: 0, autoKey: true });
    expect(store.editLinkedPose(p, {}, result)).toBe(true);
    apply(store.state.project!);
    expect(at(left).distanceTo(goal)).toBeLessThan(1e-4);
    expect(store.state.project!.limbModes).toEqual(p.limbModes);
    verify();
  });

  it(
    mode + ' right hand can reach up, out or across from the same start, with no drag accumulation',
    () => {
      const p = fresh(ik);
      const right = ik ? 'hand_r' : 'wrist_r';
      const verify = snapshot();
      const solve = capture(p, right);
      const up: V3 = [0.12, 0.77, 0.21];
      const first = solve(up);
      expect(at(right).distanceTo(first.goal)).toBeLessThan(1e-4);
      for (const d of [
        [-0.36, 0.32, 0.2],
        [0.6, 0.17, 0.25],
      ] as V3[]) {
        const { goal } = solve(d);
        expect(at(right).distanceTo(goal)).toBeLessThan(1e-4);
        verify();
      }
      expect(solve(up).result).toEqual(first.result);
      expect(solve([0, 0, 0]).result).toEqual({});
      verify();
    },
  );

  it(mode + ' foot lift transfers weight toward the planted leg and counterposes the arms', () => {
    const p = fresh(ik);
    const driver = ik ? 'foot_l' : 'ankle_l';
    const verify = snapshot();
    const hip = at('hips'),
      support = at('shin_r'),
      leftHand = at('wrist_l'),
      rightHand = at('wrist_r');
    const { goal } = capture(p, driver)([0.03, 0.23, 0.29]);
    expect(at(driver).distanceTo(goal)).toBeLessThan(1e-4);
    expect(at('hips').x - hip.x).toBeLessThan(-0.08);
    expect(at('shin_r').distanceTo(support)).toBeGreaterThan(0.08);
    expect(at('wrist_r').z - rightHand.z).toBeGreaterThan(at('wrist_l').z - leftHand.z);
    verify('ankle_l');
  });

  it(mode + ' foot can return from a lifted pose but cannot sink below the support foot', () => {
    const p = fresh(ik);
    const driver = ik ? 'foot_r' : 'ankle_r';
    const verify = snapshot();
    const origin = at(driver);
    const { result } = capture(p, driver)([0, 0.26, 0.18]);
    expect(at(driver).y - origin.y).toBeGreaterThan(0.25);
    capture(p, driver, result)([0, -0.5, -0.18]);
    expect(at(driver).distanceTo(origin)).toBeLessThan(2e-5);
    verify();
  });

  it(
    mode + ' loaded crouch follows a rotated and translated master without moving either foot',
    () => {
      const p = fresh(ik);
      putKey(
        p.tracks.root,
        0,
        pose(
          [0.8, 0.2, -0.4],
          new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.84).toArray(),
        ),
      );
      apply(p);
      const verify = snapshot();
      const knee = at('shin_r');
      const { goal } = capture(p, 'hips')([0.06, -0.25, 0.08]);
      expect(at('hips').distanceTo(goal)).toBeLessThan(1e-5);
      expect(at('shin_r').distanceTo(knee)).toBeGreaterThan(0.21);
      verify();
    },
  );
}

it('keeps unreachable targets finite, protects limb lengths, and does not mutate the live skeleton during solve', () => {
  const p = fresh();
  const verify = snapshot();
  const before = rig.deformation();
  const follow = captureMannyFollow(rig, p, 0, {}, 'wrist_l')!;
  const target = rig.bodyBone('wrist_l').matrixWorld.clone();
  expect(follow.solve(target.clone().setPosition(NaN, 1, 0))).toEqual({});
  const out = follow.solve(target.setPosition(5, 8, 4));
  expect(rig.deformation()).toEqual(before);
  apply(p, out);
  for (const b of rig.bones.values())
    expect(b.matrixWorld.elements.every(Number.isFinite)).toBe(true);
  verify();
});

it('leaves unrelated modes, rotation controls and already driven bones alone', () => {
  const p = fresh();
  expect(isMannyDriver('root')).toBe(false);
  expect(isMannyDriver('forearm_r')).toBe(false);
  expect(captureMannyFollow(rig, p, 0, {}, 'hand_l')).toBeUndefined();
  expect(canFollowManny({ ...p, editing: 'firstPerson' }, 0)).toBe(false);
  p.tracks.chest.following = [rig.captureFollowing('chest', 5, true, false)];
  expect(canFollowManny(p, 4)).toBe(true);
  expect(canFollowManny(p, 5)).toBe(false);
});
it('keeps the IK marker on a reachable wrist even for extreme reaches and folds', () => {
  const p = fresh(true);
  const verify = snapshot();
  const solve = capture(p, 'hand_l');
  const length =
    at('upperarm_l').distanceTo(at('forearm_l')) + at('forearm_l').distanceTo(at('wrist_l'));
  for (const delta of [
    [1, 1.9, 2],
    [-0.25, 0.4, -0.14],
  ] as V3[]) {
    const { result } = solve(delta);
    expect(at('wrist_l').distanceTo(new Vector3(...result.hand_l!.p))).toBeLessThan(2e-5);
    const extension = at('wrist_l').distanceTo(at('upperarm_l'));
    expect(extension).toBeLessThan(length);
    expect(extension).toBeGreaterThan(length * 0.239);
    verify();
  }
});

import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { ensureCurve } from '../src/core/curves';
import { addAnimationLayer } from '../src/core/layers';
import {
  createProject,
  evaluate,
  forLayer,
  pose,
  sample,
  switchParent,
  validateProject,
  type Project,
} from '../src/core/model';
import { StudioStore } from '../src/core/store';
import { trackFrames } from '../src/core/timelineKeys';

const body = () => forLayer(createProject({}, false), 'body');
const reach = (x = 0.35) => ({
  hand_l: pose([x, 1.45, 0.52]),
  chest: pose([0, 0, 0], new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), x).toArray()),
  hips: pose([x / 3, 0, 0]),
});
function editor(project: Project, autoKey = true) {
  const store = new StudioStore();
  store.patch({ project, autoKey, selected: 'hand_l', frame: 12 });
  return store;
}

describe('linked control edits', () => {
  it('previews from the starting pose and keys one undoable solve without touching grip curves', () => {
    const p = body();
    const thumb = ensureCurve(p.tracks.hand_l, 'thumb');
    const before = structuredClone(p);
    const s = editor(p);
    s.patch({ playing: true });
    s.beginGesture();
    let notifications = 0;
    const unsubscribe = s.subscribe(() => notifications++);
    expect(s.editLinkedPose(p, {}, { ...reach(0.65), head: pose([0, 0.1, 0]) })).toBe(true);
    expect(s.editLinkedPose(p, {}, reach())).toBe(true);
    expect(notifications).toBe(2);
    expect(s.state.playing).toBe(false);
    expect(s.state.revision).toBe(0);
    expect(s.state.project).toBe(p);
    expect(s.state.drafts.head).toBeUndefined();
    expect(s.poseGestureChanged()).toBe(true);
    const preview = evaluate(p, 12, s.state.drafts);
    s.endGesture();
    unsubscribe();
    expect(notifications).toBe(3);
    expect(s.state.revision).toBe(1);
    expect(s.state.drafts).toEqual({});
    const keyed = s.state.project!;
    expect(keyed.tracks.foot_l).toBe(p.tracks.foot_l);
    expect(keyed.tracks.hand_l.curves!.thumb).toEqual(thumb);
    expect(keyed.tracks.chest.curves!.px).toBeUndefined();
    const actual = evaluate(keyed, 12);
    for (const id of ['hand_l', 'hips', 'chest'] as const) {
      expect(trackFrames(keyed.tracks[id])).toEqual([0, 12]);
      expect(actual[id].p).toEqual(preview[id].p.map((v) => expect.closeTo(v, 6)));
      expect(actual[id].q).toEqual(preview[id].q.map((v) => expect.closeTo(v, 6)));
    }
    expect(p).toEqual(before);
    expect(validateProject(structuredClone(keyed))).toBeTruthy();
    s.undo();
    expect(s.state.project).toEqual(before);
    s.redo();
    expect(s.state.project).toEqual(keyed);
  });

  it.each([true, false])('clears previews on return and cancel, auto key %s', (autoKey) => {
    const p = body();
    const s = editor(p, autoKey);
    const initial = { head: pose([0, 0.05, 0]) };
    s.patch({ drafts: initial });
    s.beginGesture();
    s.editLinkedPose(p, initial, reach());
    expect(s.poseGestureChanged()).toBe(true);
    expect(s.editLinkedPose(p, initial, {})).toBe(false);
    expect(s.state.drafts).toEqual(initial);
    expect(s.poseGestureChanged()).toBe(false);
    s.endGesture();
    s.beginGesture();
    s.editLinkedPose(p, initial, reach());
    s.cancelGesture();
    expect(s.state.drafts).toEqual(initial);
    expect(s.state.project).toEqual(p);
    s.undo();
    expect(s.state.drafts).toEqual(initial);
  });

  it.each(['addKey', 'keySelected'] as const)(
    'keeps overlapping unkeyed poses together for %s',
    (command) => {
      const p = body();
      const s = editor(p, false);
      const initial = { head: pose([0, 0.05, 0]) };
      s.patch({ drafts: initial });
      s.beginGesture();
      s.editLinkedPose(p, initial, reach());
      s.endGesture();
      s.beginGesture();
      s.editLinkedPose(p, structuredClone(s.state.drafts), { hand_l: reach(0.4).hand_l });
      s.endGesture();
      const snapshot = structuredClone(s.state.drafts);
      s.beginGesture();
      s.editLinkedPose(p, snapshot, reach(0.5));
      s.cancelGesture();
      s.patch({ drafts: snapshot });
      expect(s.state.project).toEqual(p);
      const revision = s.state.revision;
      s[command]();
      expect(s.state.revision).toBe(revision + 1);
      expect(s.state.drafts).toEqual(initial);
      expect(evaluate(s.state.project!, 12).hand_l.p[0]).toBeCloseTo(0.4);
      expect(trackFrames(s.state.project!.tracks.chest)).toEqual([0, 12]);
      expect(trackFrames(s.state.project!.tracks.head)).toEqual([0]);
      s.undo();
      expect(s.state.project).toEqual(p);
    },
  );

  it('keys FK orientations as continuous quaternions and never adds position curves', () => {
    const p = body();
    p.limbModes = { body: { arm_l: [{ frame: 0, mode: 'fk' }] } };
    p.tracks.wrist_l.rotationMode = 'quaternion';
    const s = editor(p);
    s.patch({ selected: 'wrist_l' });
    const wrist = reach().chest;
    const opposite = pose([0, 0, 0], [-wrist.q[0], -wrist.q[1], -wrist.q[2], -wrist.q[3]]);
    s.editLinkedPose(p, {}, { wrist_l: opposite, forearm_l: reach(0.9).chest });
    const { wrist_l, forearm_l } = s.state.project!.tracks;
    expect(wrist_l.curves!.px).toBeUndefined();
    expect(wrist_l.curves!.qw!.keys.at(-1)!.value).toBeGreaterThan(0);
    expect(sample(wrist_l, 12).q[1]).toBeCloseTo(wrist.q[1]);
    expect(trackFrames(forearm_l)).toEqual([0, 12]);
  });

  it('solves parented world targets after their moving parents, regardless of input order', () => {
    const p = switchParent(body(), 'hand_l', 'elbow_l', 0);
    const s = editor(p);
    const hand = reach().hand_l;
    s.editLinkedPose(
      p,
      {},
      { hand_l: hand, elbow_l: pose([0.5, 1, 0.2]), root: pose([0.1, 0, 0]) },
    );
    const actual = evaluate(s.state.project!, 12);
    expect(actual.hand_l.p).toEqual(hand.p.map((v) => expect.closeTo(v, 6)));
    expect(actual.elbow_l.p[0]).toBeCloseTo(0.5);
  });

  it('honors layer masks, disabled controls, insertion locks and weighted static layer frames', () => {
    const p = addAnimationLayer(body(), 'additive');
    const layer = p.layers!.at(-1)!;
    layer.excluded.push('hips');
    layer.weight = 0.5;
    p.tracks.chest.lockedChannels = ['ry'];
    p.tracks.elbow_l.keyLock = true;
    const s = editor(p);
    const targets = { ...reach(), elbow_l: pose([0.6, 0.9, 0.2]), wrist_l: reach().chest };
    s.editLinkedPose(p, {}, targets);
    const next = s.state.project!;
    for (const id of ['chest', 'hips', 'elbow_l', 'wrist_l'] as const)
      expect(next.tracks[id]).toBe(p.tracks[id]);
    expect(next.layers![0]).toEqual(p.layers![0]);
    expect(evaluate(next, 12).hand_l.p[0]).toBeCloseTo(0.35);
    layer.static = true;
    const staticEditor = editor(p);
    staticEditor.editLinkedPose(p, {}, targets);
    const keyed = staticEditor.state.project!;
    expect(trackFrames(keyed.tracks.hand_l)).toEqual([0]);
    expect(evaluate(keyed, 12).hand_l.p[0]).toBeCloseTo(0.35);
    expect(sample(keyed.tracks.chest, 0).q[1]).not.toBe(0);
  });

  it('rejects blocked or invalid input as a whole without leaving follower keys', () => {
    const p = body();
    const s = editor(p);
    p.tracks.hand_l.keyLock = true;
    expect(s.editLinkedPose(p, {}, reach())).toBe(false);
    p.tracks.hand_l.keyLock = false;
    expect(s.editLinkedPose(p, {}, { ...reach(), chest: pose([NaN, 0, 0]) })).toBe(false);
    expect(s.state.project).toBe(p);
    expect(s.state.revision).toBe(0);
    expect(s.state.drafts).toEqual({});
  });
});

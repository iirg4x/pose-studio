import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { addAnimationLayer } from '../src/core/layers';
import { ensureCurve } from '../src/core/curves';
import { createProject, evaluate, pose, putKey, sample, validateProject } from '../src/core/model';
import type { ControlId, Project } from '../src/core/model';
import { StudioStore } from '../src/core/store';
import { trackFrames } from '../src/core/timelineKeys';
import { applyNativeAssist } from '../src/rig/nativeAssist';

function editor(project: Project, frame: number, ...selection: ControlId[]) {
  const s = new StudioStore();
  s.patch({ project, ready: true, selection, selected: selection[0], frame });
  return s;
}

describe('native animation assistance', () => {
  it('learns through neighbouring keys and predicts a bounded continuation without overwrites', () => {
    const project = createProject({}, false);
    const track = project.tracks.root;
    putKey(track, 12, pose([1, 0, 0]));
    putKey(track, 24, pose([2, 2, 0]));
    const s = editor(project, 6, 'root');
    expect(applyNativeAssist(s, 'predict')).toBe(true);
    const learned = s.state.project!.tracks.root;
    expect(trackFrames(learned)).toEqual([0, 6, 12, 24]);
    expect(sample(learned, 6).p[1]).toBeLessThan(0);
    expect(learned.keys).toEqual(track.keys);
    expect(applyNativeAssist(s, 'predict')).toBe(false);
    expect(s.state.revision).toBe(1);
    s.setFrame(36);
    expect(applyNativeAssist(s, 'predict')).toBe(true);
    const x = sample(s.state.project!.tracks.root, 36).p[0];
    expect(x).toBeGreaterThan(2);
    expect(x).toBeLessThan(3);
    expect(track.curves).toBeUndefined();
  });

  it('predicts FK rotation across an Euler wrap without inventing position keys', () => {
    const q = (angle: number) =>
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (angle * Math.PI) / 180).toArray();
    const project = createProject({}, false);
    const track = project.tracks.index_01_l;
    putKey(track, 0, pose([0, 0, 0], q(170)));
    putKey(track, 20, pose([1, 0, 0], q(-170)));
    const s = editor(project, 10, 'index_01_l');
    expect(applyNativeAssist(s, 'arc')).toBe(false);
    expect(applyNativeAssist(s, 'predict')).toBe(true);
    const after = s.state.project!.tracks.index_01_l;
    expect(after.curves?.px).toBeUndefined();
    expect(Math.abs(sample(after, 10).q[1])).toBeCloseTo(1);
    expect(validateProject(structuredClone(s.state.project))).toBeTruthy();
  });

  it('bakes constant gravity in world coordinates on multiple controls in one undo step', () => {
    const project = createProject({}, false);
    putKey(project.tracks.root, 24, pose([2, 0, 0]));
    putKey(project.tracks.elbow_l, 24, pose([1, 1, 0]));
    const s = editor(project, 12, 'elbow_l', 'root');
    const a = evaluate(project, 0),
      b = evaluate(project, 24);
    expect(applyNativeAssist(s, 'arc')).toBe(true);
    expect(s.state.revision).toBe(1);
    const next = s.state.project!;
    const halfway = evaluate(next, 12);
    for (const id of ['root', 'elbow_l'] as const) {
      expect(halfway[id].p[0]).toBeCloseTo((a[id].p[0] + b[id].p[0]) / 2);
      expect(halfway[id].p[1]).toBeCloseTo((a[id].p[1] + b[id].p[1]) / 2 + 9.81 / 8);
      expect(next.tracks[id].keys).toEqual(project.tracks[id].keys);
      expect(trackFrames(next.tracks[id])).toHaveLength(25);
      expect(next.tracks[id].curves?.rx).toBeUndefined();
    }
    expect(validateProject(structuredClone(next))).toBeTruthy();
    s.undo();
    expect(s.state.project).toEqual(project);
    s.redo();
    expect(s.state.project).toEqual(next);
  });

  it('applies a damped spring only in the active span and skips other keyed markers', () => {
    const project = createProject({}, false);
    const track = project.tracks.root;
    putKey(track, 12, pose([1, 0, 0]));
    putKey(track, 36, pose([2, 0, 0]));
    const curve = ensureCurve(track, 'rx');
    curve.keys.splice(2, 0, { frame: 20, value: 5, handle: 'flat', interpolation: 'bezier' });
    const s = editor(project, 12, 'root');
    expect(applyNativeAssist(s, 'spring')).toBe(true);
    const after = s.state.project!.tracks.root;
    expect(sample(after, 17).p[0]).toBeGreaterThan(2);
    expect(sample(after, 36).p[0]).toBe(2);
    expect(after.curves!.rx).toEqual(curve);
    const frames = after.curves!.px!.keys.map((k) => k.frame);
    expect(frames).not.toContain(20);
    expect(frames).not.toContain(6);
  });

  it('respects key locks, masks, drafts and static layers', () => {
    const p = addAnimationLayer(createProject({}, false), 'additive');
    for (const id of ['root', 'elbow_l', 'elbow_r', 'hand_l'] as const)
      putKey(p.tracks[id], 24, pose([1, 0, 0]));
    const layer = p.layers!.at(-1)!;
    layer.excluded.push('elbow_l');
    p.tracks.elbow_r.keyLock = true;
    p.tracks.root.lockedChannels = ['py'];
    const s = editor(p, 8, 'root', 'elbow_l', 'elbow_r', 'hand_l');
    s.patch({ drafts: { hand_l: pose([5, 0, 0]) } });
    for (const mode of ['predict', 'arc', 'spring'] as const)
      expect(applyNativeAssist(s, mode)).toBe(false);
    expect(s.state.revision).toBe(0);
    expect(s.state.drafts.hand_l?.p[0]).toBe(5);
    layer.static = true;
    s.patch({ drafts: {} });
    expect(applyNativeAssist(s, 'predict')).toBe(false);
    layer.static = false;
    expect(applyNativeAssist(s, 'predict')).toBe(true);
    const next = s.state.project!;
    expect(next.layers![0]).toEqual(p.layers![0]);
    expect(next.layers!.at(-1)!.tracks.hand_l.curves?.px?.keys).toHaveLength(3);
    for (const id of ['root', 'elbow_l', 'elbow_r'] as const)
      expect(next.tracks[id]).toEqual(p.tracks[id]);
  });

  it('bakes at the chosen strength through a weighted animation layer', () => {
    const base = createProject({}, false);
    putKey(base.tracks.root, 24, pose([2, 0, 0]));
    const p = addAnimationLayer(base, 'additive');
    p.layers!.at(-1)!.weight = 0.5;
    putKey(p.tracks.root, 24, pose([1, 0, 0]));
    const s = editor(p, 24, 'root');
    expect(applyNativeAssist(s, 'arc', 0.25)).toBe(true);
    const next = s.state.project!;
    expect(next.layers![0].tracks.root).toEqual(base.tracks.root);
    expect(evaluate(next, 12).root.p[1]).toBeCloseTo((0.25 * 9.81) / 8);
    expect(evaluate(next, 24).root.p[0]).toBeCloseTo(2.5);
    expect(validateProject(structuredClone(next))).toBeTruthy();
  });

  it('reads curve-only keys, protects existing timeline markers and avoids partial edits', () => {
    const p = createProject({}, false),
      track = p.tracks.root;
    const x = ensureCurve(track, 'px');
    x.keys.push({ frame: 20, value: 100, interpolation: 'linear', handle: 'flat' });
    const s = editor(p, 20, 'root');
    expect(applyNativeAssist(s, 'predict')).toBe(false);
    s.setFrame(5);
    s.beginGesture();
    expect(applyNativeAssist(s, 'predict')).toBe(false);
    s.endGesture();
    s.patch({ playing: true });
    expect(applyNativeAssist(s, 'predict')).toBe(false);
    s.patch({ playing: false });
    expect(applyNativeAssist(s, 'predict', 0)).toBe(false);
    expect(s.state.revision).toBe(0);
    expect(applyNativeAssist(s, 'predict')).toBe(true);
    const after = s.state.project!.tracks.root;
    expect(trackFrames(after)).toEqual([0, 5, 20]);
    expect(after.curves?.px?.keys.at(-1)).toEqual(x.keys.at(-1));
    expect(s.state.revision).toBe(1);
  });
});

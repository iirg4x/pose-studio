import { describe, expect, it } from 'vitest';
import { baseCurve, ensureCurve } from '../src/core/curves';
import { lockCurveKeys } from '../src/core/curveLocks';
import { addAnimationLayer, activeAnimationLayer } from '../src/core/layers';
import {
  createProject,
  pose,
  putKey,
  clone,
  switchParent,
  validateProject,
  type ControlId,
} from '../src/core/model';
import { StudioStore } from '../src/core/store';
import { keyDelta, trackFrames, validKeys } from '../src/core/timelineKeys';

const keys = (id: ControlId, ...frames: number[]) => frames.map((frame) => ({ id, frame }));
function fixture() {
  const p = createProject({}, false),
    store = new StudioStore();
  for (const id of ['hand_l', 'hand_r'] as const)
    for (const frame of [10, 20]) putKey(p.tracks[id], frame, pose([frame / 100, 0, 0]));
  store.patch({ project: p, selected: 'hand_l' });
  store.selectTimeline(keys('hand_l', 10, 20));
  return store;
}

describe('Timing commands', () => {
  it('moves a group through itself in either direction, preserving selection through undo and redo', () => {
    const s = fixture();
    const original = clone(s.state.project);
    s.patch({ playing: true });
    let paints = 0;
    const unsubscribe = s.subscribe(() => paints++);
    expect(s.retimeSelection({ kind: 'nudge', frames: 10 })).toBe(true);
    expect(paints).toBe(1);
    unsubscribe();
    expect(s.state.playing).toBe(false);
    expect(s.state.timelineSelection).toEqual(keys('hand_l', 20, 30));
    expect(trackFrames(s.state.project!.tracks.hand_l)).toEqual([0, 20, 30]);
    s.undo();
    expect(s.state.project).toEqual(original);
    expect(s.state.timelineSelection).toEqual(keys('hand_l', 10, 20));
    s.redo();
    expect(s.state.timelineSelection).toEqual(keys('hand_l', 20, 30));
    expect(s.retimeSelection({ kind: 'nudge', frames: -10 })).toBe(true);
    expect(s.state.project).toEqual(original);
  });

  it('retimes both sides of selected Bezier segments and keeps exterior handles unchanged', () => {
    const s = fixture();
    const original = ensureCurve(s.state.project!.tracks.hand_l, 'px');
    Object.assign(original.keys[1], { handle: 'free', left: [-2, 1], right: [3, 2] });
    Object.assign(original.keys[2], { handle: 'free', left: [-2, -3], right: [3, 1] });
    expect(s.retimeSelection({ kind: 'scale', factor: 2 })).toBe(true);
    const curve = s.state.project!.tracks.hand_l.curves!.px!;
    expect(trackFrames(s.state.project!.tracks.hand_l)).toEqual([0, 10, 30]);
    expect(curve.keys[1].left).toEqual([-2, 1]);
    expect(curve.keys[1].right).toEqual([6, 2]);
    expect(curve.keys[2].left).toEqual([-4, -3]);
    expect(curve.keys[2].right).toEqual([3, 1]);
    for (const t of [1, 2, 5, 8, 9])
      expect(baseCurve(curve, 10 + t * 2)).toBeCloseTo(baseCurve(original, 10 + t), 4);
    expect(s.retimeSelection({ kind: 'scale', factor: 0.5 })).toBe(true);
    expect(s.state.project!.tracks.hand_l.curves!.px).toEqual(original);
  });

  it('preserves the order of mixed subframe and integer markers when compressing', () => {
    const s = fixture();
    const track = s.state.project!.tracks.hand_l;
    putKey(track, 11, pose());
    putKey(track, 11.25, pose());
    s.selectTimeline(keys('hand_l', 10, 11, 11.25));
    expect(s.retimeSelection({ kind: 'scale', factor: 0.5 })).toBe(true);
    expect(s.state.timelineSelection).toEqual(keys('hand_l', 10, 10.5, 10.625));
  });

  it('scales an elastic period in frames while retaining its amplitude', () => {
    const s = fixture();
    const original = ensureCurve(s.state.project!.tracks.hand_l, 'py');
    Object.assign(original.keys[1], {
      interpolation: 'elastic',
      elastic: { amplitude: 20, period: 3 },
    });
    expect(s.retimeSelection({ kind: 'scale', factor: 0.5 })).toBe(true);
    expect(s.state.project!.tracks.hand_l.curves!.py!.keys[1].elastic).toEqual({
      amplitude: 20,
      period: 1.5,
    });
    expect(s.state.timelineSelection).toEqual(keys('hand_l', 10, 15));
  });

  it('stagger offsets follow first appearance of each control, including repeated selections', () => {
    const s = fixture();
    s.selectTimeline([...keys('hand_r', 10), ...keys('hand_l', 20, 10), ...keys('hand_r', 20)]);
    const before = clone(s.state.project);
    expect(s.retimeSelection({ kind: 'stagger', frames: 3 })).toBe(true);
    expect(trackFrames(s.state.project!.tracks.hand_l)).toEqual([0, 13, 23]);
    expect(s.state.project!.tracks.hand_r).toEqual(before!.tracks.hand_r);
    expect(s.retimeSelection({ kind: 'stagger', frames: -3 })).toBe(true);
    expect(s.state.project).toEqual(before);
  });

  it('duplicates sparse curve keys and attachment switches at the playhead, extending the clip without changing the clipboard', () => {
    const s = fixture();
    s.copyTimeline();
    const clipboard = s.state.keyClipboard;
    const p = switchParent(s.state.project!, 'hand_l', 'world', 10);
    const curve = ensureCurve(p.tracks.hand_r, 'py');
    curve.keys.push({ frame: 25, value: 3, interpolation: 'linear', handle: 'flat' });
    s.patch({ project: p });
    s.selectTimeline([...keys('hand_l', 10), ...keys('hand_r', 25)]);
    s.setFrame(90);
    expect(s.retimeSelection({ kind: 'duplicate' })).toBe(true);
    expect(s.state.keyClipboard).toBe(clipboard);
    const after = s.state.project!;
    expect(after.end).toBe(105);
    expect(after.tracks.hand_l.spaces.at(-1)?.frame).toBe(90);
    expect(after.tracks.hand_r.curves!.py!.keys.at(-1)?.frame).toBe(105);
    expect(after.tracks.hand_r.keys).toEqual(p.tracks.hand_r.keys);
    expect(s.state.timelineSelection).toEqual([...keys('hand_l', 90), ...keys('hand_r', 105)]);
    validateProject(after);
    s.undo();
    expect(s.state.project).toEqual(p);
  });

  it('rejects collisions within and outside the selection, invalid offsets and frame overflow without partial updates', () => {
    const s = fixture();
    s.patch({ playing: true });
    const before = clone(s.state);
    expect(s.retimeSelection({ kind: 'nudge', frames: -10 })).toBe(false);
    expect(s.state.message).toMatch(/overlap/);
    expect(s.retimeSelection({ kind: 'scale', factor: 0.01 })).toBe(false);
    expect(s.retimeSelection({ kind: 'scale', factor: 0 })).toBe(false);
    expect(s.retimeSelection({ kind: 'nudge', frames: -11 })).toBe(false);
    expect(s.retimeSelection({ kind: 'nudge', frames: 2400 })).toBe(false);
    expect(s.retimeSelection({ kind: 'nudge', frames: 0.5 })).toBe(false);
    expect(s.retimeSelection({ kind: 'stagger', frames: 2 })).toBe(false);
    expect(s.retimeSelection({ kind: 'duplicate' })).toBe(false);
    s.undo();
    expect(s.state).toEqual({ ...before, message: s.state.message });
  });

  it('respects insertion locks on duplicate without blocking edits to existing keys', () => {
    const s = fixture();
    lockCurveKeys(s.state.project!.tracks.hand_l, 'hand_l', 'px', true);
    s.setFrame(40);
    const before = clone(s.state);
    expect(s.retimeSelection({ kind: 'duplicate' })).toBe(false);
    expect(s.state.message).toMatch(/locked/);
    expect(s.state).toEqual({ ...before, message: s.state.message });
    expect(s.retimeSelection({ kind: 'nudge', frames: 1 })).toBe(true);
    s.undo();
    expect(s.state.project).toEqual(before.project);
  });

  it('does not author motion on static or masked controls', () => {
    const s = fixture();
    const base = s.state.project!;
    const staticLayer = addAnimationLayer(base, 'pose');
    s.patch({ project: staticLayer });
    s.selectTimeline(keys('hand_l', 0));
    expect(s.retimeSelection({ kind: 'nudge', frames: 2 })).toBe(false);
    const masked = addAnimationLayer(base, 'additive');
    activeAnimationLayer(masked)!.excluded.push('hand_l');
    s.patch({ project: masked });
    expect(s.retimeSelection({ kind: 'nudge', frames: 2 })).toBe(false);
    expect(s.state.project).toBe(masked);
    expect(s.state.revision).toBe(0);
  });

  it('indexes dense marker selections once per control and filters missing or repeated keys', () => {
    const p = createProject({}, false);
    p.end = 2400;
    const all = Array.from({ length: 2000 }, (_, i) => i);
    let reads = 0;
    const data = all.map((frame) => ({ ...pose(), frame }));
    Object.defineProperty(p.tracks.hand_l, 'keys', {
      get: () => {
        reads++;
        return data;
      },
    });
    const selection = keys('hand_l', ...all, 42, 2001);
    expect(validKeys(p, selection)).toHaveLength(2000);
    expect(keyDelta(p, selection, 700)).toBe(401);
    expect(reads).toBe(2);
  });
});

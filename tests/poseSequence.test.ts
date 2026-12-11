import { describe, expect, it } from 'vitest';
import { createProject, clone, evaluate, pose, validateProject } from '../src/core/model';
import { capturePose, type PoseStamp } from '../src/core/library';
import { buildSequence, planSequence } from '../src/core/poseSequence';
import { StudioStore } from '../src/core/store';

function step(x: number, frames: number) {
  const stamp: PoseStamp = {
    id: String(x),
    name: 'Pose ' + x,
    scope: 'control',
    layer: 'body',
    poses: { root: pose([x, 0, 0]) },
  };
  return { pose: stamp, frames };
}
const steps = [step(0, 7), step(1, 12), step(2, 5)];
describe('Pose sequence', () => {
  it('keeps authored timing, including the reverse leg', () => {
    expect(planSequence(4, steps, 'once').keys.map((k) => k.frame)).toEqual([4, 11, 23]);
    expect(planSequence(4, steps, 'loop').keys.map((k) => k.frame)).toEqual([4, 11, 23, 28]);
    expect(planSequence(4, steps, 'return').keys.map((k) => [k.frame, k.pose.id])).toEqual([
      [4, '0'],
      [11, '1'],
      [23, '2'],
      [35, '1'],
      [42, '0'],
    ]);
  });
  it('rejects invalid times and prevents partial writes beyond the frame limit', () => {
    expect(() => planSequence(0, [step(0, 0), step(1, 3)], 'once')).toThrow();
    expect(planSequence(0, [step(0, 4), step(1, 0)], 'return').end).toBe(8);
    expect(() => planSequence(0, [step(0, 4), step(1, 0)], 'loop')).toThrow();
    expect(() => planSequence(0, [step(0, 2.5), step(1, 2)], 'once')).toThrow();
    const p = createProject({}, false),
      before = clone(p);
    expect(() => buildSequence(p, 'root', 2398, steps, 'loop')).toThrow(/2400/);
    expect(p).toEqual(before);
  });
  it('extends a clip and targets the chosen control without rewriting unrelated tracks', () => {
    const p = createProject({}, false),
      start = p.end;
    const result = buildSequence(p, 'root', start, steps, 'loop');
    expect(result.loop).toEqual({ enabled: true, start, end: start + 24 });
    expect(result.end).toBe(start + 24);
    expect(evaluate(result, start + 7).root.p[0]).toBeCloseTo(1);
    expect(evaluate(result, start + 24).root.p[0]).toBeCloseTo(0);
    expect(result.tracks.camera).toEqual(p.tracks.camera);
    expect(p.end).toBe(start);
    validateProject(result);
  });
  it('inserts a saved rig pose with limb modes and retains camera keys', () => {
    const p = createProject({}, false);
    const stamp = capturePose(p, 0, {}, 'rig', 'root');
    const out = buildSequence(
      p,
      'root',
      2,
      [
        { pose: stamp, frames: 5 },
        { pose: stamp, frames: 5 },
      ],
      'once',
    );
    expect(out.tracks.camera).toEqual(p.tracks.camera);
    expect(out.tracks.root.keys.some((key) => key.frame === 7)).toBe(true);
    expect(out.limbModes?.[p.editing]?.arm_l?.some((key) => key.frame === 7)).toBe(true);
    validateProject(out);
  });
  it('rejects a mismatched rig without changing the document', () => {
    const p = createProject({}, false),
      s = capturePose(p, 0, {}, 'rig', 'root');
    s.layer = p.editing === 'body' ? 'firstPerson' : 'body';
    expect(() =>
      buildSequence(
        p,
        'root',
        0,
        [
          { pose: s, frames: 7 },
          { pose: s, frames: 7 },
        ],
        'once',
      ),
    ).toThrow(/rig view/);
  });
  it('applies the sequence in one undoable transaction', () => {
    const store = new StudioStore();
    store.open(createProject({}, false));
    store.selectControl('root');
    const before = clone(store.state.project);
    store.insertSequence(steps, 'return');
    const after = clone(store.state.project);
    expect(after).not.toEqual(before);
    store.undo();
    expect(store.state.project).toEqual(before);
    store.redo();
    expect(store.state.project).toEqual(after);
  });
});

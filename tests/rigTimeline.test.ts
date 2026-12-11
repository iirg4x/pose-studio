import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RigTimeline, retimePose } from '../src/rig/RigTimeline';
import { freshRig } from '../src/rig/edits';
import type { Vec3 } from '../src/rig/types';

function clip() {
  const rest: Vec3[] = [
    [0, 1, 0],
    [1, 1, 0],
  ];
  const joints = rest.map((position, i) => ({ name: String(i), position, parent: i - 1 }));
  const keys = [0, 8, 16, 24].map((frame) => ({
    frame,
    positions: rest.map(([x, y, z]): Vec3 => [x + frame, y, z]),
  }));
  return freshRig(joints, keys);
}
describe('Custom rig timeline', () => {
  it('moves one key past another while preserving the original undo snapshot', () => {
    const doc = clip();
    const snapshot = structuredClone(doc);
    const edited = retimePose(doc, 8, 21);
    expect(edited.keys.map((k) => k.frame)).toEqual([0, 16, 21, 24]);
    expect(edited.keys[2].positions).toBe(doc.keys[1].positions);
    expect(edited.keys[1]).toBe(doc.keys[2]);
    expect(doc).toEqual(snapshot);
  });
  it('ignores occupied, unchanged, missing and invalid destinations without adding history', () => {
    const doc = clip();
    for (const to of [0, 8, 16, 24, -1, 25, 9.5, NaN]) {
      expect(retimePose(doc, 8, to)).toBe(doc);
    }
    expect(retimePose(doc, 6, 5)).toBe(doc);
  });
  it('exposes playback, history, seek and key controls with a marker per authored pose', () => {
    const doc = clip();
    const noop = () => {};
    const html = renderToStaticMarkup(
      createElement(RigTimeline, {
        doc,
        frame: 8,
        seek: noop,
        playing: false,
        toggle: noop,
        keyPose: noop,
        remove: noop,
        ready: true,
        change: noop,
        undo: noop,
        redo: noop,
        canUndo: true,
        canRedo: false,
      }),
    );
    for (const label of [
      'Play motion',
      'Previous pose',
      'Next pose',
      'Motion frame',
      'Pose keyed',
      'Remove pose',
      'Undo rig edit',
      'Redo rig edit',
    ]) {
      expect(html).toContain('aria-label="' + label + '"');
    }
    for (const key of doc.keys)
      expect(html).toContain('aria-label="Pose at frame ' + key.frame + '"');
  });
});

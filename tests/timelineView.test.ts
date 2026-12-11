import { describe, expect, it } from 'vitest';
import {
  groupFrames,
  nearestGroup,
  selectionSpan,
  zoomAnchor,
  zoomOffset,
} from '../src/core/timelineView';
import type { TimelineKey } from '../src/core/timelineKeys';

describe('timeline view', () => {
  const keys: TimelineKey[] = [
    { id: 'root', frame: 4 },
    { id: 'hand_l', frame: 2.5 },
    { id: 'hand_r', frame: 4 },
  ];
  it('groups markers across controls without losing their selection order', () => {
    const groups = groupFrames(keys);
    expect(groups.map(([frame]) => frame)).toEqual([2.5, 4]);
    expect(groups[1][1]).toEqual([keys[0], keys[2]]);
    expect(selectionSpan(keys)).toEqual({ first: 2.5, last: 4, span: 1.5 });
    expect(selectionSpan([]).span).toBe(0);
  });
  it('selects the nearest marker in overlapping hit areas', () => {
    const groups = groupFrames(keys);
    expect(nearestGroup(groups, 3.1)[0]).toBe(2.5);
    expect(nearestGroup(groups, 3.6)[0]).toBe(4);
    expect(nearestGroup(groups, -10)[0]).toBe(2.5);
    expect(nearestGroup(groups, 99)[0]).toBe(4);
  });
  it('keeps a pinched frame under a moving finger midpoint', () => {
    const fraction = zoomAnchor(250, 100, 300);
    expect(fraction).toBe(0.5);
    const offset = zoomOffset(fraction, 900, 175);
    expect(offset).toBe(275);
    expect(zoomAnchor(275, 100 - offset, 900)).toBe(fraction);
    expect(zoomOffset(0, 900, 50)).toBe(0);
  });
});

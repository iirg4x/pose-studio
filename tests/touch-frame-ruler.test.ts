import { describe, expect, it } from 'vitest';
import { touchFrameRuler, touchRulerLabels } from '../src/components/touchFrameRuler';

describe('portrait touch frame ruler', () => {
  it('places each frame tick and the live label at the real frame position', () => {
    const ticks = touchFrameRuler(20);
    expect(ticks).toHaveLength(21);
    expect(ticks.filter((m) => m.major).map((m) => m.frame)).toEqual([0, 5, 10, 15, 20]);
    const { labels, active } = touchRulerLabels(ticks, 13, 20);
    expect(active).toBe(0.65);
    expect(labels.map((m) => m.frame)).toEqual([0, 5, 10, 15, 20]);
  });

  it('avoids showing a duplicate or neighboring label over the active frame', () => {
    const ticks = touchFrameRuler(20);
    expect(touchRulerLabels(ticks, 15, 20).labels.map((m) => m.frame)).toEqual([0, 5, 10, 20]);
    expect(touchRulerLabels(ticks, 19, 20).labels.map((m) => m.frame)).toEqual([0, 5, 10, 15]);
  });

  it('keeps long-duration rulers bounded and respects the actual clip end', () => {
    for (const end of [90, 997, 27_000]) {
      const ticks = touchFrameRuler(end);
      expect(ticks.length).toBeLessThanOrEqual(27);
      expect(ticks.at(-1)).toEqual({ frame: end, at: 1, major: true });
    }
    expect(touchFrameRuler(0)).toEqual([{ frame: 0, at: 0, major: true }]);
    expect(touchRulerLabels(touchFrameRuler(0), 0, 0)).toEqual({ active: 0, labels: [] });
  });
});

import { describe, expect, it } from 'vitest';
import {
  reviewSample,
  reviewTimeline,
  trackValue,
  type ReviewTiming,
} from '../src/agent/reviewTimeline';

const play = (options: Partial<ReviewTiming>, loop = true) =>
  reviewTimeline({ sheet: false, ...options }, 32, 30, loop);

describe('inspection camera clock', () => {
  it('holds the original source timing unless asked for new samples', () => {
    expect(play({}).frames).toEqual(Array.from({ length: 33 }, (_, i) => i));
    expect(play({ from: 3, to: 6, slow: 2 })).toEqual({
      frames: [3, 3.5, 4, 4.5, 5, 5.5, 6],
      extended: false,
    });
    expect(play({ sheet: true, frames: [2.375, 0, 15.25] }).frames).toEqual([2.375, 0, 15.25]);
    expect(play({ sheet: true }).frames).toEqual([0, 8, 16, 24, 32]);
  });
  it('passes each translated join once including on a slowed clock', () => {
    const { frames, extended } = play({ slow: 4, repeat: 3 });
    expect(extended).toBe(true);
    expect(frames).toHaveLength(385);
    expect(frames.slice(127, 130).map((f) => reviewSample(f, 32))).toEqual([
      { frame: 31.75, lap: 0 },
      { frame: 32, lap: 0 },
      { frame: 0.25, lap: 1 },
    ]);
    expect(reviewSample(96, 32)).toEqual({ frame: 32, lap: 2 });
    expect(reviewSample(-0.25, 32)).toEqual({ frame: 31.75, lap: -1 });
    expect(reviewSample(-32, 32)).toEqual({ frame: 0, lap: -1 });
    for (const f of frames) {
      const { frame, lap } = reviewSample(f, 32);
      expect(frame + lap * 32).toBe(f);
    }
  });
  it('centres the measured event even when it sits between quarter frames', () => {
    const { frames, extended } = play({ around: 1.125, window: 0.4, slow: 4 });
    expect(extended).toBe(true);
    expect(frames[0]).toBe(-4.875);
    expect(frames[24]).toBe(1.125);
    expect(frames[48]).toBe(7.125);
    const finite = play({ around: 1.125, window: 0.4, slow: 4 }, false);
    expect(finite.extended).toBe(false);
    expect(finite.frames).toHaveLength(29);
    expect(finite.frames[4]).toBe(1.125);
    expect(play({ around: 32, window: 0.4, slow: 2 }, false).frames.at(-1)).toBe(32);
  });
  it('provides a usable default for very short or low-rate clips', () => {
    expect(reviewTimeline({ sheet: false, around: 0 }, 1, 120, false).frames).toEqual([0, 1]);
    expect(reviewTimeline({ sheet: false, around: 1 }, 3, 1, false).frames).toEqual([0, 1, 2]);
    expect(reviewTimeline({ sheet: false, around: 0 }, 2, 120, true).frames).toHaveLength(25);
    expect(() => reviewTimeline({ sheet: false, around: 0, window: 10 }, 1, 120, false)).toThrow(
      /window/,
    );
  });
  it('continues a translating track outside the clip without slowing the camera at the seam', () => {
    const path = [-1, 1, 3, 5, 7];
    for (const f of [-8, -3.5, -0.25, 0, 3.5, 4, 9.5, 12])
      expect(trackValue(path, f, 8)).toBeCloseTo(2 * f - 1, 9);
    expect(trackValue(path, -0.25)).toBe(-1);
    expect(trackValue(path, 6)).toBe(7);
  });
  it('rejects incompatible ranges, loops, playback choices and non-finite times', () => {
    for (const options of [
      { repeat: 2, from: 1 },
      { repeat: 2, around: 1 },
      { repeat: 13 },
      { repeat: 1.5 },
      { slow: 0 },
      { slow: 5 },
      { sheet: true, slow: 2 },
      { sheet: true, around: 4 },
      { to: 36 },
      { window: 0.5 },
      { window: 0, around: 2 },
      { window: NaN, around: 1 },
      { window: 2e10, around: 2 },
      { around: -1 },
      { around: NaN },
      { around: 32.5 },
      { around: 1, from: 0 },
      { frames: [3.5] },
      { sheet: true, frames: [NaN] },
      { sheet: true, frames: [] },
    ])
      expect(() => play(options)).toThrow();
    expect(() => play({ repeat: 2 }, false)).toThrow(/loop/);
  });
});

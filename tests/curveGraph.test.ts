import { describe, it, expect } from 'vitest';
import {
  bounds,
  curvePath,
  graphTarget,
  fitGraph,
  graphChannel,
  pinchCenter,
  transformView,
} from '../src/components/curveGraph';
import { baseCurve, channelSample, type Curve } from '../src/core/curves';
import { createProject } from '../src/core/model';
describe('Curve graph navigation and drawing', () => {
  const view = { from: 10, to: 90, min: -10, max: 10 };
  const center = { x: bounds.left + 200, y: bounds.top + 100 };
  it('keeps the point between two fingers pinned during zoom and pan', () => {
    const start = pinchCenter({ x: center.x - 40, y: center.y }, { x: center.x + 40, y: center.y });
    const at = pinchCenter(
      { x: center.x - 40, y: center.y + 10 },
      { x: center.x + 120, y: center.y + 10 },
    );
    const scale = start.distance / at.distance;
    const next = transformView(view, start, at, 400, 200, scale, scale, 90);
    expect(next).toEqual({ from: 26, to: 66, min: -4.5, max: 5.5 });
  });
  it('keeps pan and wheel movement independent and clamps extreme zoom', () => {
    const next = transformView(
      view,
      center,
      { x: center.x + 50, y: center.y - 10 },
      400,
      200,
      1,
      1,
      90,
    );
    expect(next).toEqual({ from: 0, to: 80, min: -11, max: 9 });
    const wide = transformView(view, center, center, 400, 200, 1e9, 1, 90);
    expect(wide.to - wide.from).toBe(90 * 16);
    expect(wide.min).toBe(view.min);
    const tiny = transformView(view, center, center, 400, 200, 0, 0, 90);
    expect(tiny.to - tiny.from).toBe(1);
    expect(tiny.max).toBeGreaterThan(tiny.min);
  });
  it('draws a sub-pixel hold with a vertical jump exactly at the key', () => {
    const curve: Curve = {
      modifiers: [],
      keys: [
        { frame: 0, value: 0, interpolation: 'step', handle: 'flat' },
        { frame: 1, value: 1, interpolation: 'step', handle: 'flat' },
        { frame: 2, value: 0, interpolation: 'step', handle: 'flat' },
      ],
    };
    const path = curvePath(
      curve,
      (f) => baseCurve(curve, f),
      { from: 0, to: 1000, min: 0, max: 1 },
      100,
      100,
    );
    expect(path).toContain('L54.10,112.00 L54.10,12.00 L54.20,12.00 L54.20,112.00');
  });
  it('reuses the angle projection without changing the animation samples', () => {
    const project = createProject(),
      track = project.tracks.root;
    const series = graphChannel(track, 'rx');
    for (const frame of [0, 3.5, 11, 19.1, 24, project.end]) {
      expect(series.sample(frame)).toBeCloseTo(channelSample(track, 'rx', frame), 8);
    }
    const fit = fitGraph([series], project.end);
    for (const k of series.curve.keys) {
      expect(k.value).toBeGreaterThan(fit.min);
      expect(k.value).toBeLessThan(fit.max);
    }
  });
});

it('resolves a nearby tangent beneath a dense key hit area', () => {
  const curve: Curve = {
    keys: [0, 6].map((frame) => ({ frame, value: 1, interpolation: 'bezier', handle: 'flat' })),
    modifiers: [],
  };
  const identity = (n: number) => n;
  const pick = (x: number) => graphTarget(curve, new Set([0]), { x, y: 1 }, identity, identity);
  expect(pick(0.3)).toEqual({ kind: 'keys', frame: 0 });
  expect(pick(2.1)).toEqual({ kind: 'right', frame: 0 });
  expect(pick(5.9)).toEqual({ kind: 'keys', frame: 6 });
});

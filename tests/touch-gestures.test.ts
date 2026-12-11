import { describe, it, expect, vi } from 'vitest';
import { TouchGestures } from '../src/scene/touchGestures';
import { tabletPixelRatio, RenderBudget, DisplayCadence } from '../src/scene/renderBudget';
const point = (id: number, x: number, y = 0, kind: 'touch' | 'pen' | 'mouse' = 'touch') => ({
  id,
  x,
  y,
  kind,
});
const actions = (pose = false) => ({
  beginPose: vi.fn(() => pose),
  startPose: vi.fn(),
  movePose: vi.fn(),
  finishPose: vi.fn(),
  tap: vi.fn(),
  orbit: vi.fn(),
  panZoom: vi.fn(),
});
describe('Unified viewport gestures', () => {
  for (const [kind, threshold] of [
    ['touch', 14],
    ['pen', 10],
    ['mouse', 3],
  ] as const) {
    it(kind + ' selects on contact but ignores jitter throughout the tap deadzone', () => {
      const a = actions(true),
        g = new TouchGestures(a);
      g.down(point(1, 50, 50, kind));
      expect(a.beginPose).toHaveBeenCalledOnce();
      for (const [dx, dy] of [
        [Math.min(3, threshold / 2), 2],
        [-Math.min(4, threshold / 2), 1],
        [0, -Math.min(5, threshold)],
        [threshold, 0],
        [0, 0],
      ])
        g.move(point(1, 50 + dx, 50 + dy, kind));
      g.up(point(1, 52, 51, kind));
      expect(a.startPose).not.toHaveBeenCalled();
      expect(a.movePose).not.toHaveBeenCalled();
      expect(a.finishPose).toHaveBeenCalledExactlyOnceWith(false);
      expect(a.tap).not.toHaveBeenCalled();
      expect(a.orbit).not.toHaveBeenCalled();
    });
    it(
      kind + ' consumes the deadzone once, with continuous movement back toward the touch origin',
      () => {
        const a = actions(true),
          g = new TouchGestures(a);
        g.down(point(1, 20, 30, kind));
        g.move(point(1, 20 + threshold + 1, 30, kind));
        expect(a.startPose).toHaveBeenCalledExactlyOnceWith(point(1, 20 + threshold, 30, kind));
        expect(a.movePose).toHaveBeenLastCalledWith(point(1, 21 + threshold, 30, kind));
        g.move(point(1, 20 + threshold - 1, 30, kind));
        g.move(point(1, 20, 30, kind));
        expect(a.startPose).toHaveBeenCalledOnce();
        expect(a.movePose).toHaveBeenCalledTimes(3);
        g.up(point(1, 20, 30, kind));
      },
    );
  }
  it('uses radial displacement, not accumulated finger travel, to start a drag', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.down(point(1, 0));
    for (let n = 0; n < 12; n++) g.move(point(1, n % 2 ? 9 : -9, 9));
    expect(a.startPose).not.toHaveBeenCalled();
    g.move(point(1, 12, 12));
    const anchor = a.startPose.mock.calls[0][0];
    expect(Math.hypot(anchor.x, anchor.y)).toBeCloseTo(14);
    expect(anchor.x).toBeCloseTo(anchor.y);
  });
  it('cancels a pending tap for two-finger navigation without starting a pose edit', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.down(point(1, 0));
    g.move(point(1, 8));
    g.down(point(2, 108));
    g.move(point(2, 208));
    g.up(point(1, 8));
    g.up(point(2, 208));
    expect(a.startPose).not.toHaveBeenCalled();
    expect(a.movePose).not.toHaveBeenCalled();
    expect(a.finishPose).toHaveBeenCalledExactlyOnceWith(true);
    expect(a.panZoom).toHaveBeenCalledWith({ x: 108, y: 0, dx: 50, dy: 0, scale: 0.5 });
  });
  it('does not turn a release-coordinate jump into a pose edit', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.down(point(1, 0));
    g.up(point(1, 30));
    expect(a.startPose).not.toHaveBeenCalled();
    expect(a.movePose).not.toHaveBeenCalled();
  });
  it('uses a tap or background orbit without touching the pose', () => {
    const a = actions(),
      g = new TouchGestures(a);
    g.down(point(1, 0));
    g.move(point(1, 3));
    g.up(point(1, 3));
    expect(a.tap).toHaveBeenCalledTimes(1);
    expect(a.orbit).not.toHaveBeenCalled();
    g.down(point(2, 0));
    g.move(point(2, 20));
    g.up(point(2, 20));
    expect(a.orbit).toHaveBeenCalledWith(20, 0);
    expect(a.finishPose).not.toHaveBeenCalled();
  });
  it('keeps direct posing as one undo gesture', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.down(point(1, 0));
    g.move(point(1, 2));
    expect(a.movePose).not.toHaveBeenCalled();
    g.move(point(1, 20));
    g.move(point(1, 30));
    g.up(point(1, 30));
    expect(a.beginPose).toHaveBeenCalledTimes(1);
    expect(a.finishPose).toHaveBeenCalledExactlyOnceWith(false);
    expect(a.orbit).not.toHaveBeenCalled();
  });
  it('rolls back tentative keys when a second finger begins pan/pinch and waits for all fingers to lift', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.down(point(1, 0));
    g.move(point(1, 20));
    g.down(point(2, 120));
    expect(a.finishPose).toHaveBeenCalledExactlyOnceWith(true);
    g.move(point(2, 220));
    expect(a.panZoom).toHaveBeenCalledWith({ x: 120, y: 0, dx: 50, dy: 0, scale: 0.5 });
    g.up(point(2, 220));
    g.move(point(1, 80));
    g.up(point(1, 80));
    expect(a.movePose).toHaveBeenCalledTimes(1);
    expect(a.orbit).not.toHaveBeenCalled();
    expect(a.tap).not.toHaveBeenCalled();
    expect(g.active).toBe(false);
  });
  it('ignores palm contacts while the pen owns the gesture', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.down(point(1, 0, 0, 'pen'));
    g.down(point(2, 200));
    g.move(point(2, 250));
    g.cancel(2);
    g.move(point(1, 25, 0, 'pen'));
    g.up(point(2, 250));
    g.up(point(1, 25, 0, 'pen'));
    expect(a.panZoom).not.toHaveBeenCalled();
    expect(a.finishPose).toHaveBeenCalledExactlyOnceWith(false);
  });
  it('cancellation restores the pose once and permits a fresh gesture', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.down(point(1, 0));
    g.move(point(1, 20));
    g.cancel();
    g.cancel();
    expect(a.finishPose).toHaveBeenCalledExactlyOnceWith(true);
    g.down(point(2, 0));
    expect(a.beginPose).toHaveBeenCalledTimes(2);
  });
});
describe('Touch viewport tools', () => {
  it('Orbit ignores taps and allows navigation over a control', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.setTool('orbit');
    g.down(point(1, 50));
    g.up(point(1, 50));
    g.down(point(2, 50));
    g.move(point(2, 70));
    g.up(point(2, 70));
    expect(a.orbit).toHaveBeenCalledWith(20, 0);
    expect(a.tap).not.toHaveBeenCalled();
    expect(a.beginPose).not.toHaveBeenCalled();
    expect(a.finishPose).not.toHaveBeenCalled();
    g.down(point(3, 50), true);
    g.up(point(3, 50));
    expect(a.tap).toHaveBeenCalledTimes(1);
  });
  it('Fine consumes jitter and scales the absolute drag without drift', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.setTool('fine');
    g.down(point(1, 10, 10));
    g.move(point(1, 18, 10));
    expect(a.movePose).not.toHaveBeenCalled();
    g.move(point(1, 58, 10));
    g.move(point(1, 14, 14));
    g.move(point(1, 58, 10));
    g.up(point(1, 58, 10));
    expect(a.startPose).toHaveBeenCalledWith(point(1, 18, 10));
    expect(a.movePose.mock.calls).toEqual([
      [point(1, 28, 10)],
      [point(1, 17, 11)],
      [point(1, 28, 10)],
    ]);
    expect(a.finishPose).toHaveBeenCalledExactlyOnceWith(false);
  });
  it('switching modes cancels a tentative edit and ignores its release', () => {
    const a = actions(true),
      g = new TouchGestures(a);
    g.down(point(1, 0));
    g.move(point(1, 50));
    g.setTool('orbit');
    g.up(point(1, 70));
    expect(a.finishPose).toHaveBeenCalledExactlyOnceWith(true);
    expect(a.tap).not.toHaveBeenCalled();
  });
});
describe('Tablet drawing budget', () => {
  it('bounds high-DPI fill without inflating low-DPI displays', () => {
    expect(tabletPixelRatio(1280, 800, 3)).toBe(1.25);
    expect(tabletPixelRatio(1280, 800, 1)).toBe(1);
    const ratio = tabletPixelRatio(2560, 1600, 3);
    expect(2560 * 1600 * ratio * ratio).toBeCloseTo(2100000);
  });
  it('requires sustained slow or fast frames before adjusting', () => {
    const budget = new RenderBudget();
    for (let n = 0; n < 39; n++) expect(budget.sample(30)).toBe(false);
    expect(budget.sample(30)).toBe(true);
    expect(budget.quality).toBe(1.125);
    for (let n = 0; n < 179; n++) expect(budget.sample(12)).toBe(false);
    expect(budget.sample(12)).toBe(true);
    expect(budget.quality).toBe(1.25);
  });
});

describe('display cadence', () => {
  it('tracks 120Hz without following missed-frame outliers', () => {
    const cadence = new DisplayCadence();
    let now = 100;
    for (let n = 0; n < 121; n++) {
      now += n % 7 === 0 ? 1000 / 60 : 1000 / 120;
      cadence.observe(now);
    }
    expect(cadence.milliseconds).toBeCloseTo(1000 / 120);
  });
  it('adapts drawing quality to the actual high-refresh budget', () => {
    const budget = new RenderBudget();
    for (let n = 0; n < 40; n++) budget.sample(14, 1000 / 120);
    expect(budget.quality).toBe(1.125);
  });
  it('can settle at a new display cadence after a mode change', () => {
    const cadence = new DisplayCadence();
    let now = 100;
    for (let n = 0; n < 120; n++) {
      now += 1000 / 120;
      cadence.observe(now);
    }
    cadence.reset();
    for (let n = 0; n < 121; n++) {
      now += 1000 / 60;
      cadence.observe(now);
    }
    expect(cadence.milliseconds).toBeCloseTo(1000 / 60);
  });
});

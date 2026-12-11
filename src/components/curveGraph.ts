import {
  baseCurve,
  baseSample,
  channelSample,
  channelValue,
  handles,
  readCurve,
  type Channel,
  type Curve,
} from '../core/curves';
import type { Track } from '../core/model';

export type GraphView = { from: number; to: number; min: number; max: number };
type Point = { x: number; y: number };
type Pinch = Point & { distance: number };
export const bounds = { left: 54, right: 16, top: 12, bottom: 26 };

export function pinchCenter(a: Point, b: Point): Pinch {
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    distance: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

/** Keep the point under the original midpoint beneath the moving fingers.
 * Recompute from the initial view to avoid cumulative drift and clamp singular scales. */
export function transformView(
  view: GraphView,
  start: Point,
  at: Point,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number,
  end: number,
): GraphView {
  const span = view.to - view.from,
    range = view.max - view.min;
  const nextSpan = Math.min(Math.max(1, end * 16), Math.max(1, span * scaleX)),
    nextRange = Math.min(1e9, Math.max(1e-6, range * scaleY));
  const from =
    view.from + ((start.x - bounds.left) * span - (at.x - bounds.left) * nextSpan) / width;
  const max =
    view.max - ((start.y - bounds.top) * range - (at.y - bounds.top) * nextRange) / height;
  return { from, to: from + nextSpan, max, min: max - nextRange };
}

export function frameTicks(from: number, to: number, width: number) {
  const target = Math.max(1, (to - from) / Math.max(2, Math.floor(width / 100))),
    power = 10 ** Math.floor(Math.log10(target));
  const step = Math.max(1, ([1, 2, 5, 10].find((n) => n * power >= target) ?? 10) * power),
    first = Math.ceil(from / step) * step;
  return Array.from(
    { length: Math.min(100, Math.max(0, Math.floor((to - first) / step) + 1)) },
    (_, i) => Math.round(first + i * step),
  );
}

// readCurve projects every rotation key. Reuse that projection for angle unwrapping
// across all samples of a given track instead of allocating it for every pixel.
export function graphChannel(track: Track, channel: Channel) {
  const curve = readCurve(track, channel);
  const sample =
    !track.curves?.[channel] && ['rx', 'ry', 'rz'].includes(channel)
      ? (frame: number) => {
          const value = channelValue(baseSample(track, frame), channel, track.rotationOrder);
          return value + Math.round((baseCurve(curve, frame) - value) / 360) * 360;
        }
      : (frame: number) => channelSample(track, channel, frame);
  return { channel, curve, sample };
}
type GraphChannel = ReturnType<typeof graphChannel>;

export function fitGraph(series: GraphChannel[], end: number): GraphView {
  let lo = Infinity,
    hi = -Infinity;
  const add = (value: number) => {
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  };
  for (const { curve, sample } of series) {
    for (const k of curve.keys) add(k.value);
    for (let i = 0; i <= 360; i++) add(sample((i / 360) * end));
  }
  const pad = Math.max(
    (hi - lo) * 0.16,
    series[0].channel.startsWith('q') ? 0.002 : hi === lo ? 1 : 0.01,
  );
  return { from: 0, to: end, min: lo - pad, max: hi + pad };
}

/** Merge pixel samples with every visible authored key. A short hold gets an
 * exact vertical edge even if adjacent frames fit inside one pixel. */
export function curvePath(
  curve: Curve,
  sample: (f: number) => number,
  view: GraphView,
  width: number,
  height: number,
) {
  const count = Math.min(1200, Math.max(64, Math.ceil(width / 2)));
  const { from, to, min, max } = view;
  const commands: string[] = [];
  const append = (frame: number, value: number) => {
    const x = bounds.left + ((frame - from) * width) / (to - from),
      y = bounds.top + ((max - value) * height) / (max - min);
    commands.push((commands.length ? 'L' : 'M') + x.toFixed(2) + ',' + y.toFixed(2));
  };
  const keys = curve.keys,
    modified = curve.modifiers.some((m) => m.enabled);
  let k = 0;
  while (k < keys.length && keys[k].frame <= from) k++;
  append(from, sample(from));
  for (let i = 1; i <= count; i++) {
    const frame = from + (i / count) * (to - from);
    while (k < keys.length && keys[k].frame <= frame) {
      const f = keys[k].frame;
      if (keys[k - 1]?.interpolation === 'step')
        append(f, modified ? sample(f - 1e-7) : keys[k - 1].value);
      append(f, modified ? sample(f) : keys[k].value);
      k++;
    }
    if (keys[k - 1]?.frame !== frame) append(frame, sample(frame));
  }
  return commands.join(' ');
}

export function tangentSides(curve: Curve, i: number) {
  return (['left', 'right'] as const).filter((side) => {
    const segment = side === 'left' ? i - 1 : i;
    return (
      segment >= 0 &&
      segment < curve.keys.length - 1 &&
      ['bezier', 'loop'].includes(curve.keys[segment].interpolation)
    );
  });
}
// Transparent touch targets overlap on dense curves. Resolve against screen
// distance, including tangents, rather than the SVG paint order.
export function graphTarget(
  curve: Curve,
  selected: Set<number>,
  at: Point,
  x: (f: number) => number,
  y: (v: number) => number,
) {
  let target: { kind: 'keys' | 'left' | 'right'; frame: number } | undefined;
  let nearest = Infinity;
  for (const [i, k] of curve.keys.entries()) {
    const dx = x(k.frame) - at.x,
      dy = y(k.value) - at.y;
    const distance = dx * dx + dy * dy;
    if (distance < nearest) {
      nearest = distance;
      target = { kind: 'keys', frame: k.frame };
    }
    if (!selected.has(k.frame)) continue;
    const h = handles(curve, i);
    for (const side of tangentSides(curve, i)) {
      const distance =
        (x(k.frame + h[side][0]) - at.x) ** 2 + (y(k.value + h[side][1]) - at.y) ** 2;
      if (distance < nearest) {
        nearest = distance;
        target = { kind: side, frame: k.frame };
      }
    }
  }
  return target;
}

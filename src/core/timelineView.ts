import type { TimelineKey } from './timelineKeys';

// Resolve to a stable frame fraction even when the sticky track names hide the start.
export function zoomAnchor(clientX: number, left: number, width: number) {
  return Math.max(0, Math.min(1, (clientX - left) / Math.max(1, width)));
}

export function zoomOffset(fraction: number, width: number, xInLane: number) {
  return Math.max(0, Math.round(fraction * width - xInLane));
}

export function groupFrames(keys: TimelineKey[]) {
  const groups = new Map<number, TimelineKey[]>();
  for (const key of keys) {
    const group = groups.get(key.frame);
    if (group) group.push(key);
    else groups.set(key.frame, [key]);
  }
  return [...groups].sort(([a], [b]) => a - b);
}

export function selectionSpan(keys: TimelineKey[]) {
  let first = Infinity,
    last = -Infinity;
  for (const { frame } of keys) {
    first = Math.min(first, frame);
    last = Math.max(last, frame);
  }
  return keys.length ? { first, last, span: last - first } : { first: 0, last: 0, span: 0 };
}

// Overlapping touch targets should resolve by distance to the diamond, not by paint order.
export function nearestGroup(groups: ReturnType<typeof groupFrames>, frame: number) {
  let low = 0,
    high = groups.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (groups[mid][0] < frame) low = mid + 1;
    else high = mid;
  }
  if (!low) return groups[0];
  if (low === groups.length || frame - groups[low - 1][0] <= groups[low][0] - frame)
    return groups[low - 1];
  return groups[low];
}

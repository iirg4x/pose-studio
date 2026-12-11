import { useLayoutEffect, useRef, useState, type RefObject, type PointerEvent } from 'react';
import { zoomAnchor, zoomOffset } from '../core/timelineView';

type Point = { x: number; y: number };
type Pinch = { distance: number; zoom: number; fraction: number; y: number; top: number };
const midpoint = (a: Point, b: Point) => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
  distance: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)),
});
export function useTimelineZoom(
  scroll: RefObject<HTMLDivElement | null>,
  grid: RefObject<HTMLDivElement | null>,
  cancelEdit: () => void,
  end: number,
) {
  const [zoom, setZoom] = useState(1);
  const fingers = useRef(new Map<number, Point>()),
    pinch = useRef<Pinch | null>(null),
    pan = useRef<Point | null>(null);
  const anchor = useRef<{ fraction: number; clientX: number } | null>(null);
  const maxZoom = Math.max(8, Math.min(128, Math.ceil(end / 12)));
  const align = () => {
    const el = scroll.current,
      lane = grid.current,
      a = anchor.current;
    if (!el || !lane || !a) return;
    const r = lane.getBoundingClientRect();
    el.scrollLeft = zoomOffset(a.fraction, r.width, a.clientX - r.left - el.scrollLeft);
    anchor.current = null;
  };
  useLayoutEffect(align, [zoom]);
  const change = (value: number, clientX: number, fraction: number) => {
    const next = Math.max(1, Math.min(maxZoom, Math.round(value * 100) / 100));
    anchor.current = { clientX, fraction };
    if (next === zoom) align();
    setZoom(next);
  };
  const focusZoom = (value: number, frame?: number) => {
    const lane = grid.current,
      el = scroll.current;
    if (!lane || !el) return;
    const r = lane.getBoundingClientRect();
    const center = (r.left + el.scrollLeft + el.getBoundingClientRect().right) / 2;
    change(value, center, frame === undefined ? zoomAnchor(center, r.left, r.width) : frame / end);
  };
  // Single-finger swipes on bare lanes pan. A second finger always takes
  // ownership, cancelling a pending key move or marquee without committing it.
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch' || !grid.current || !grid.current.contains(e.target as Node))
      return;
    const points = fingers.current,
      el = e.currentTarget;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (points.size === 1) {
      pan.current = null;
      if (
        (e.target as Element).closest('.key-track,.track-content') &&
        !(e.target as Element).closest('button,.time-ruler,.box-armed,.axis-curve-strip')
      ) {
        pan.current = { x: e.clientX + el.scrollLeft, y: e.clientY + el.scrollTop };
        el.setPointerCapture(e.pointerId);
      }
      return;
    }
    e.stopPropagation();
    if (points.size === 2) {
      cancelEdit();
      pan.current = null;
      const [a, b] = points.values(),
        center = midpoint(a, b),
        r = grid.current.getBoundingClientRect();
      pinch.current = {
        distance: center.distance,
        zoom,
        fraction: zoomAnchor(center.x, r.left, r.width),
        y: center.y,
        top: el.scrollTop,
      };
    }
    for (const id of points.keys()) if (!el.hasPointerCapture(id)) el.setPointerCapture(id);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const points = fingers.current;
    if (!points.has(e.pointerId)) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const start = pinch.current,
      el = e.currentTarget;
    if (start) {
      e.stopPropagation();
      if (points.size !== 2) return;
      const [a, b] = points.values(),
        center = midpoint(a, b);
      el.scrollTop = start.top + start.y - center.y;
      change((start.zoom * center.distance) / start.distance, center.x, start.fraction);
    } else if (pan.current) {
      el.scrollLeft = pan.current.x - e.clientX;
      el.scrollTop = pan.current.y - e.clientY;
    }
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (!fingers.current.delete(e.pointerId)) return;
    if (pinch.current) e.stopPropagation();
    if (!fingers.current.size) {
      pinch.current = null;
      pan.current = null;
    }
  };
  return {
    zoom,
    maxZoom,
    focusZoom,
    gestures: {
      onPointerDownCapture: down,
      onPointerMoveCapture: move,
      onPointerUpCapture: up,
      onPointerCancelCapture: up,
    },
  };
}

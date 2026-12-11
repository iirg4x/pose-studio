import { useCallback, useLayoutEffect, useState, useRef } from 'react';
import { measureTouchViewport } from '../platform/touchViewport';

type TimelineMorePosition = {
  left: number;
  top: number;
  maxWidth: number;
  maxHeight: number;
};

const initialTimelineMorePosition: TimelineMorePosition = {
  left: 8,
  top: 8,
  maxWidth: 320,
  maxHeight: 480,
};

/** Position a portal beside its trigger and keep it reachable through keyboard and orientation changes. */
export function useTimelinePopover(more: boolean, split = false) {
  const moreTrigger = useRef<HTMLButtonElement>(null),
    morePanel = useRef<HTMLDivElement>(null);
  const [morePosition, setMorePosition] = useState<TimelineMorePosition>(
    initialTimelineMorePosition,
  );
  const placeMore = useCallback(() => {
    const viewport = measureTouchViewport({
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        visualViewport: window.visualViewport,
      }),
      trigger = moreTrigger.current?.getBoundingClientRect();
    if (!viewport.width || !viewport.height) return;
    const inset = Math.max(4, split ? 12 : 8),
      gap = split ? 8 : 6,
      leftEdge = viewport.offsetLeft + inset,
      topEdge = viewport.offsetTop + inset,
      rightEdge = viewport.offsetLeft + viewport.width - inset,
      bottomEdge = viewport.offsetTop + viewport.height - inset,
      maxWidth = Math.max(1, rightEdge - leftEdge),
      maxHeight = Math.max(1, bottomEdge - topEdge),
      panel = morePanel.current,
      panelRect = panel?.getBoundingClientRect(),
      fallbackWidth = split ? 240 : 340,
      fallbackHeight = split ? 280 : 320,
      width = Math.min(
        panelRect?.width && panelRect.width > 0 ? panelRect.width : fallbackWidth,
        maxWidth,
      ),
      measuredHeight = Math.max(
        panelRect?.height && panelRect.height > 0 ? panelRect.height : 0,
        panel?.scrollHeight ?? 0,
      ),
      naturalHeight = Math.min(measuredHeight || fallbackHeight, maxHeight);
    let left = rightEdge - width,
      top = topEdge,
      availableHeight = maxHeight;
    if (trigger) {
      left = trigger.right - width;
      const belowTop = trigger.bottom + gap,
        belowRoom = Math.max(0, bottomEdge - belowTop),
        aboveRoom = Math.max(0, trigger.top - gap - topEdge),
        below = belowRoom >= naturalHeight || belowRoom >= aboveRoom;
      availableHeight = Math.max(1, below ? belowRoom : aboveRoom);
      const height = Math.min(naturalHeight, availableHeight);
      top = below ? belowTop : trigger.top - gap - height;
    }
    const next: TimelineMorePosition = {
      left: Math.min(Math.max(left, leftEdge), rightEdge - width),
      top: Math.min(Math.max(top, topEdge), bottomEdge - Math.min(naturalHeight, availableHeight)),
      maxWidth,
      maxHeight: availableHeight,
    };
    setMorePosition((current) =>
      current.left === next.left &&
      current.top === next.top &&
      current.maxWidth === next.maxWidth &&
      current.maxHeight === next.maxHeight
        ? current
        : next,
    );
  }, [split]);
  useLayoutEffect(() => {
    if (!more) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        placeMore();
      });
    };
    placeMore();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (morePanel.current) observer?.observe(morePanel.current);
    if (moreTrigger.current) observer?.observe(moreTrigger.current);
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('orientationchange', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.visualViewport?.addEventListener('resize', schedule, { passive: true });
    window.visualViewport?.addEventListener('scroll', schedule, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('orientationchange', schedule);
      window.removeEventListener('scroll', schedule, true);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
    };
  }, [more, placeMore]);

  return { trigger: moreTrigger, panel: morePanel, position: morePosition, place: placeMore };
}

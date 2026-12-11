import { useRef } from 'react';

// The regular close and expand buttons remain available without a swipe.
export function SheetGrip({ up, down }: { up?: () => void; down: () => void }) {
  const origin = useRef<number | null>(null);
  return (
    <div
      aria-hidden="true"
      className="sheet-grip"
      onPointerDown={(e) => {
        if (!e.isPrimary) return;
        origin.current = e.clientY;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerUp={(e) => {
        if (!e.isPrimary || origin.current === null) return;
        const distance = e.clientY - origin.current;
        origin.current = null;
        if (distance >= 36) down();
        else if (distance <= -36) up?.();
      }}
      onPointerCancel={() => {
        origin.current = null;
      }}
    />
  );
}

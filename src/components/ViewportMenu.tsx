import { BodyFollowButton } from './BodyFollowButton';
import { useRef, useState } from 'react';
import { ChevronDown, Focus, House, Maximize, Minimize } from 'lucide-react';
import { ContextMenu } from './MenuBar';
import type { MenuItem } from './MenuBar';
import { usePresence } from '../hooks';

/** The viewport's own View menu: framing, cameras and scene presentation. */
export function ViewportMenu({
  items,
  frameSelection,
  resetCamera,
  focused,
  toggleFocus,
}: {
  items: MenuItem[];
  frameSelection: () => void;
  resetCamera: () => void;
  focused: boolean;
  toggleFocus?: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null),
    [open, setOpen] = useState<{ x: number; y: number } | null>(null),
    presence = usePresence(open);
  return (
    <nav className="viewport-menu" aria-label="Viewport" data-editor-overlay>
      <button
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={!!open}
        onClick={() => {
          const r = trigger.current!.getBoundingClientRect();
          setOpen(open ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        <span>View</span>
        <ChevronDown size={12} />
      </button>
      <div className="viewport-actions" role="group" aria-label="Viewport shortcuts">
        <button
          type="button"
          aria-label="Frame selected"
          title="Frame selected (F)"
          onClick={frameSelection}
        >
          <Focus size={16} />
        </button>
        <button
          type="button"
          aria-label="Reset view"
          title="Reset view (Home)"
          onClick={resetCamera}
        >
          <House size={16} />
        </button>
        {toggleFocus && (
          <button
            type="button"
            aria-pressed={focused}
            aria-label={focused ? 'Restore panels' : 'Maximize viewport'}
            title={focused ? 'Restore panels' : 'Maximize viewport'}
            onClick={toggleFocus}
          >
            {focused ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
        )}
        <BodyFollowButton />
      </div>
      {presence.value && (
        <ContextMenu
          x={presence.value.x}
          y={presence.value.y}
          label="View"
          items={items}
          exiting={presence.exiting}
          close={() => {
            setOpen(null);
            trigger.current?.focus();
          }}
        />
      )}
    </nav>
  );
}

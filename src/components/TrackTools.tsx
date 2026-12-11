import { createPortal } from 'react-dom';
import { useState, type CSSProperties } from 'react';
import {
  ListChecks,
  Scan,
  BoxSelect,
  ListTree,
  FoldVertical,
  Ghost,
  Check,
  ZoomIn,
  Filter,
  ZoomOut,
} from 'lucide-react';
import { MotionPresence } from './Motion';
import { isTouch as isAndroid } from '../platform/storage';
import { useTimelinePopover } from './useTimelinePopover';
import { useTransientPopover } from '../hooks/transientPopover';
import type { ControlId } from '../core/model';

type Props = {
  zoom: number;
  maxZoom: number;
  focusZoom: (zoom: number) => void;
  armed: boolean;
  multiSelect: boolean;
  toggleMulti: () => void;
  toggleBox: () => void;
  selectedOnly: boolean;
  toggleFilter: () => void;
  hasBase: boolean;
  showReferences: boolean;
  setShowReferences: (on: boolean) => void;
  fold: (ids: Set<ControlId>) => void;
  ids: ControlId[];
  focus: () => void;
  selectAll: () => void;
  cancel: () => void;
};
export function TrackTools({
  zoom,
  maxZoom,
  focusZoom,
  armed,
  multiSelect,
  toggleMulti,
  toggleBox,
  selectedOnly,
  toggleFilter,
  hasBase,
  showReferences,
  setShowReferences,
  fold,
  ids,
  focus,
  selectAll,
  cancel,
}: Props) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const {
    trigger: toolsButton,
    panel: toolsMenu,
    position,
  } = useTimelinePopover(toolsOpen, !isAndroid);
  const { announce } = useTransientPopover({
    owner: 'track-options',
    open: toolsOpen,
    onClose: () => setToolsOpen(false),
    rootRef: toolsMenu,
    triggerRef: toolsButton,
  });
  return (
    <div className="track-view-tools">
      {!isAndroid && (
        <button
          className="track-filter"
          aria-pressed={selectedOnly}
          title="Show only selected controls"
          aria-label="Show only selected controls"
          onClick={toggleFilter}
        >
          <Filter size={15} />
          <span>Selected only</span>
        </button>
      )}
      <button
        title="Zoom out timeline"
        aria-label="Zoom out timeline"
        disabled={zoom === 1}
        onClick={() => focusZoom(zoom - 1)}
      >
        <ZoomOut size={18} />
      </button>
      {!isAndroid && (
        <input
          type="range"
          className="studio-range timeline-zoom"
          aria-label="Timeline magnification"
          min={1}
          max={maxZoom}
          step={0.1}
          value={zoom}
          aria-valuetext={zoom + '×'}
          style={{ '--progress': ((zoom - 1) / (maxZoom - 1)) * 100 + '%' } as CSSProperties}
          onChange={(e) => focusZoom(Number(e.currentTarget.value))}
        />
      )}
      <output aria-label="Timeline zoom">{zoom}×</output>
      <button
        title="Zoom in timeline"
        aria-label="Zoom in timeline"
        disabled={zoom >= maxZoom}
        onClick={() => focusZoom(zoom + 1)}
      >
        <ZoomIn size={18} />
      </button>
      <div className="track-options">
        <button
          className="timeline-multi"
          title="Tap to select several keys"
          aria-label="Multi select keyframes"
          aria-pressed={multiSelect}
          onClick={() => {
            cancel();
            toggleMulti();
          }}
        >
          <ListChecks size={17} />
        </button>
        <button
          ref={toolsButton}
          title="Track options"
          aria-label="Track options"
          aria-expanded={toolsOpen}
          onClick={() => {
            if (!toolsOpen) announce();
            setToolsOpen(!toolsOpen);
          }}
        >
          <ListTree size={20} />
        </button>
        {createPortal(
          <MotionPresence show={toolsOpen}>
            <div
              ref={toolsMenu}
              className="track-options-menu"
              role="menu"
              aria-label="Track display options"
              data-editor-overlay
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                setToolsOpen(false);
                toolsButton.current?.focus();
              }}
              style={position}
            >
              <button
                role="menuitemcheckbox"
                aria-label="Box select timeline keys"
                aria-checked={armed}
                onClick={() => {
                  focus();
                  toggleBox();
                  setToolsOpen(false);
                }}
              >
                <BoxSelect size={17} />
                <span>Box select keys</span>
                {armed && (
                  <Check size={16} aria-hidden="true" style={{ marginInlineStart: 'auto' }} />
                )}
              </button>
              <button
                onClick={() => {
                  selectAll();
                  setToolsOpen(false);
                }}
              >
                <ListChecks size={16} />
                Select all matching keys
              </button>
              <button
                disabled={zoom === 1}
                onClick={() => {
                  focusZoom(1);
                  setToolsOpen(false);
                }}
              >
                <Scan size={16} />
                Fit timeline
              </button>
              <button
                role="menuitemcheckbox"
                aria-label="Multi select keyframes"
                aria-checked={multiSelect}
                onClick={() => {
                  cancel();
                  toggleMulti();
                  setToolsOpen(false);
                }}
              >
                <ListChecks size={17} />
                <span>Multi-select keys</span>
                {multiSelect && (
                  <Check size={16} aria-hidden="true" style={{ marginInlineStart: 'auto' }} />
                )}
              </button>
              <button
                aria-label="Zoom out timeline"
                disabled={zoom === 1}
                onClick={() => {
                  focusZoom(zoom - 1);
                  setToolsOpen(false);
                }}
              >
                <ZoomOut size={17} />
                <span>Zoom out</span>
              </button>
              <button
                aria-label="Zoom in timeline"
                disabled={zoom >= maxZoom}
                onClick={() => {
                  focusZoom(zoom + 1);
                  setToolsOpen(false);
                }}
              >
                <ZoomIn size={17} />
                <span>Zoom in</span>
              </button>
              <button
                onClick={() => {
                  fold(new Set());
                  setToolsOpen(false);
                }}
              >
                <ListTree size={17} />
                Expand all tracks
              </button>
              <button
                onClick={() => {
                  fold(new Set(ids.filter((id) => id !== 'root')));
                  setToolsOpen(false);
                }}
              >
                <FoldVertical size={17} />
                Collapse track groups
              </button>
              <button
                role="menuitemcheckbox"
                aria-label="Show only selected controls"
                aria-checked={selectedOnly}
                onClick={() => {
                  toggleFilter();
                  setToolsOpen(false);
                }}
              >
                <Filter size={17} />
                <span>Selected controls only</span>
                {selectedOnly && (
                  <Check size={16} aria-hidden="true" style={{ marginInlineStart: 'auto' }} />
                )}
              </button>
              {hasBase && (
                <button
                  aria-label="Source reference keys"
                  aria-pressed={showReferences}
                  onClick={() => {
                    setShowReferences(!showReferences);
                    try {
                      localStorage.setItem('pose-timeline-references', String(!showReferences));
                    } catch {}
                  }}
                >
                  <Ghost size={17} />
                  Source reference keys
                </button>
              )}
            </div>
          </MotionPresence>,
          document.body,
        )}
      </div>
    </div>
  );
}

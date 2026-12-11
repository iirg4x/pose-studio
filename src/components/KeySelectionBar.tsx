import { useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronDown,
  ChevronsLeftRight,
  ChevronsRightLeft,
  Copy,
  CopyPlus,
  ClipboardPaste,
  FlipHorizontal2,
  Trash2,
  Settings2,
  Scan,
  X,
  Check,
} from 'lucide-react';
import { studio } from '../core/store';
import type { TimelineKey } from '../core/timelineKeys';
import { selectionSpan } from '../core/timelineView';
import { useTransientPopover } from '../hooks/transientPopover';
import { useTimelinePopover } from './useTimelinePopover';
import { MotionPresence } from './Motion';
import './key-selection.css';

type Props = {
  selection: TimelineKey[];
  status?: string;
  armed: boolean;
  multi: boolean;
  clipboard: boolean;
  reset: () => void;
  settings: (e: MouseEvent<HTMLButtonElement>) => void;
  fit: (zoom: number, frame: number) => void;
  end: number;
};

function FrameField({
  label,
  value,
  apply,
}: {
  label: string;
  value: number;
  apply: (frames: number) => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const field = e.currentTarget.elements.namedItem('frames') as HTMLInputElement;
        apply(field.valueAsNumber);
      }}
    >
      <label>
        {label}
        <input
          name="frames"
          aria-label={label + ' in frames'}
          type="number"
          inputMode="numeric"
          defaultValue={value}
          min={1}
          max={2400}
          step={1}
          required
          onFocus={(e) => e.target.select()}
        />
      </label>
      <button
        type="submit"
        aria-label={'Apply ' + label.toLowerCase()}
        title={'Apply ' + label.toLowerCase()}
      >
        <Check />
      </button>
    </form>
  );
}
export function KeySelectionBar({
  selection,
  status,
  armed,
  multi,
  clipboard,
  reset,
  settings,
  fit,
  end,
}: Props) {
  const [open, setOpen] = useState(false);
  const [issue, setIssue] = useState('');
  const { trigger, panel, position } = useTimelinePopover(open);
  const { announce, close } = useTransientPopover({
    owner: 'key-timing',
    open,
    rootRef: panel,
    triggerRef: trigger,
    onClose: () => setOpen(false),
  });
  const { first, span } = selectionSpan(selection);
  const count = selection.length,
    multiple = new Set(selection.map((k) => k.id)).size > 1;
  const nudge = (frames: number) => studio.retimeSelection({ kind: 'nudge', frames });
  const pasteMirrored = () => window.dispatchEvent(new Event('pose-paste-mirrored-keys'));
  const run = (action: () => unknown) => {
    if (action() === false) {
      setIssue(studio.state.message);
      return;
    }
    setIssue('');
    close(true);
  };
  const title =
    status ??
    (armed
      ? 'Drag to select'
      : count
        ? count + (count === 1 ? ' key' : ' keys')
        : multi
          ? 'Tap keys'
          : 'Clipboard');
  return (
    <div className="key-selection-bar" role="group" aria-label="Keyframe editing">
      <div className="key-selection-summary">
        {(count > 0 || armed || multi) && (
          <button
            type="button"
            aria-label="Clear key selection"
            title="Clear selection and exit selection tools"
            onClick={reset}
          >
            <X size={15} />
          </button>
        )}
        <span role="status">{title}</span>
      </div>
      {count > 0 ? (
        <>
          <div className="frame-nudges">
            <button
              aria-label="Move keys one frame earlier"
              title="One frame earlier"
              disabled={first === 0}
              onClick={() => nudge(-1)}
            >
              <ArrowLeftToLine size={15} />
              <span>-1</span>
            </button>
            <button
              aria-label="Move keys one frame later"
              title="One frame later"
              onClick={() => nudge(1)}
            >
              <span>+1</span>
              <ArrowRightToLine size={15} />
            </button>
          </div>
          <button
            type="button"
            title="Keyframe interpolation"
            aria-label="Keyframe interpolation"
            onClick={settings}
          >
            <Settings2 size={17} />
          </button>
          <div className="wide-key-actions">
            <button
              aria-label="Copy keyframes"
              onClick={() => studio.copyTimeline()}
              title="Copy keyframes"
            >
              <Copy size={16} />
            </button>
            <button
              aria-label="Delete selected keyframes"
              title="Delete selected keyframes"
              onClick={() => studio.deleteTimeline()}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </>
      ) : (
        <>
          {clipboard && (
            <button aria-label="Paste keyframes" onClick={() => studio.pasteTimeline()}>
              <ClipboardPaste size={16} /> Paste
            </button>
          )}
        </>
      )}
      {(count > 0 || clipboard) && (
        <button
          ref={trigger}
          aria-expanded={open}
          aria-label="Timing and key actions"
          className="timing-trigger"
          onClick={() => {
            if (!open) {
              setIssue('');
              announce();
            }
            setOpen(!open);
          }}
        >
          {' '}
          {count ? 'Timing' : 'More'} <ChevronDown size={14} />
        </button>
      )}
      {createPortal(
        <MotionPresence show={open}>
          <div
            className="timing-menu"
            ref={panel}
            style={position}
            data-editor-overlay
            role="group"
            aria-label="Timing and key actions"
            onKeyDown={(e) => e.stopPropagation()}
          >
            {count > 0 && (
              <>
                <header>
                  <span>
                    {count} {count === 1 ? 'key' : 'keys'}
                  </span>
                  <span>{span ? span + ' frames' : 'Frame ' + first}</span>
                </header>
                {issue && <small role="alert">{issue}</small>}
                {span > 0 && (
                  <FrameField
                    key={span}
                    label="Duration"
                    value={Math.max(1, Math.round(span))}
                    apply={(n) =>
                      run(() => studio.retimeSelection({ kind: 'scale', factor: n / span }))
                    }
                  />
                )}
                {multiple && (
                  <FrameField
                    label="Stagger"
                    value={2}
                    apply={(frames) =>
                      run(() => studio.retimeSelection({ kind: 'stagger', frames }))
                    }
                  />
                )}
                <hr />
                <button
                  onClick={() => run(() => fit(end / Math.max(6, span * 1.3), first + span / 2))}
                >
                  <Scan />
                  Frame selection
                </button>
                <button
                  disabled={!span}
                  onClick={() => run(() => studio.retimeSelection({ kind: 'scale', factor: 0.5 }))}
                >
                  <ChevronsRightLeft />
                  Twice as fast
                </button>
                <button
                  disabled={!span}
                  onClick={() => run(() => studio.retimeSelection({ kind: 'scale', factor: 2 }))}
                >
                  <ChevronsLeftRight />
                  Half speed
                </button>
                <button onClick={() => run(() => studio.retimeSelection({ kind: 'duplicate' }))}>
                  <CopyPlus />
                  Duplicate at playhead
                </button>
                <hr />
                <button onClick={() => run(() => studio.copyTimeline())}>
                  <Copy />
                  Copy keyframes
                </button>
              </>
            )}
            {clipboard && (
              <>
                <button onClick={() => run(() => studio.pasteTimeline())}>
                  <ClipboardPaste />
                  Paste at playhead
                </button>
                <button onClick={() => run(pasteMirrored)}>
                  <FlipHorizontal2 />
                  Paste mirrored keyframes
                </button>
              </>
            )}
            {count > 0 && (
              <button className="danger" onClick={() => run(() => studio.deleteTimeline())}>
                <Trash2 />
                Delete selected keyframes
              </button>
            )}
            <button onClick={() => close(true)}>
              <Check />
              Done
            </button>
          </div>
        </MotionPresence>,
        document.body,
      )}
    </div>
  );
}

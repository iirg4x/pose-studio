import {
  Diamond,
  Pause,
  Play,
  Redo2,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import type { RigDocument } from './rigProject';
import './rigTimeline.css';

type Props = {
  doc: RigDocument;
  frame: number;
  seek: (n: number) => void;
  playing: boolean;
  toggle: () => void;
  keyPose: () => void;
  remove: () => void;
  ready: boolean;
  change: (doc: RigDocument) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
};

/** Invalid drops preserve document identity so they never create undo entries. */
export function retimePose(doc: RigDocument, source: number, destination: number): RigDocument {
  if (
    !Number.isInteger(destination) ||
    destination < 0 ||
    destination > doc.end ||
    doc.keys.some((k) => k.frame === destination) ||
    !doc.keys.some((k) => k.frame === source)
  )
    return doc;
  const keys = doc.keys
    .map((k) => (k.frame === source ? { ...k, frame: destination } : k))
    .sort((a, b) => a.frame - b.frame);
  return { ...doc, keys };
}

type Drag = {
  doc: RigDocument;
  source: number;
  pointer: number;
  origin: number;
  width: number;
  threshold: number;
};

export function RigTimeline({
  doc,
  frame,
  seek,
  playing,
  toggle,
  keyPose,
  remove,
  ready,
  change,
  undo,
  redo,
  canUndo,
  canRedo,
}: Props) {
  const { keys, end } = doc;
  const rail = useRef<HTMLDivElement>(null);
  const scrub = useRef<HTMLInputElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<number>();
  const [entry, setEntry] = useState<string>();
  const source = drag.current?.source;
  const shown = preview ?? frame;
  const position = (n: number) => (100 * n) / end + '%';
  const keyed = keys.some((k) => k.frame === frame);
  const occupied = source !== undefined && shown !== source && keys.some((k) => k.frame === shown);
  const prev = keys.filter((k) => k.frame < frame).at(-1)?.frame ?? 0;
  const next = keys.find((k) => k.frame > frame)?.frame ?? end;

  function commit(from: number, to: number) {
    const edited = retimePose(doc, from, to);
    if (edited === doc) return;
    change(edited);
    seek(to);
  }
  function begin(e: PointerEvent<HTMLButtonElement>, from: number) {
    if (e.button !== 0 || !e.isPrimary || drag.current || !rail.current) return;
    const width = rail.current.getBoundingClientRect().width;
    if (!width) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      doc,
      source: from,
      pointer: e.pointerId,
      origin: e.clientX,
      width,
      threshold: e.pointerType === 'touch' ? 6 : 3,
    };
    setPreview(from);
    seek(from);
  }
  function destination(e: PointerEvent<HTMLButtonElement>, active: Drag) {
    const delta = e.clientX - active.origin;
    if (Math.abs(delta) < active.threshold) return active.source;
    return Math.max(0, Math.min(end, active.source + Math.round((delta * end) / active.width)));
  }
  function cancel() {
    drag.current = null;
    setPreview(undefined);
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (active?.pointer === e.pointerId) setPreview(destination(e, active));
  }
  function finish(e: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (active?.pointer !== e.pointerId) return;
    cancel();
    if (active.doc === doc) commit(active.source, destination(e, active));
  }
  function keyboard(e: KeyboardEvent, from: number) {
    if (e.key === 'Escape') {
      cancel();
      return;
    }
    if (!e.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(e.key) || drag.current) return;
    e.preventDefault();
    scrub.current?.focus({ preventScroll: true });
    commit(from, from + (e.key === 'ArrowLeft' ? -1 : 1));
  }

  return (
    <section className="rig-playback" aria-label="Motion timeline">
      <div className="rig-playback-row">
        <div className="rig-playback-history" role="group" aria-label="History">
          <button
            aria-label="Undo rig edit"
            title="Undo (Ctrl Z)"
            disabled={!canUndo}
            onClick={undo}
          >
            <Undo2 />
          </button>
          <button
            aria-label="Redo rig edit"
            title="Redo (Ctrl Y)"
            disabled={!canRedo}
            onClick={redo}
          >
            <Redo2 />
          </button>
        </div>
        <div className="rig-playback-nav" role="group" aria-label="Playback">
          <button
            className="rig-boundary"
            aria-label="First frame"
            title="First frame"
            onClick={() => seek(0)}
          >
            <SkipBack />
          </button>
          <button
            aria-label="Previous pose"
            title="Previous pose"
            disabled={frame === 0}
            onClick={() => seek(prev)}
          >
            <StepBack />
          </button>
          <button
            className="rig-play-toggle"
            aria-label={playing ? 'Pause motion' : 'Play motion'}
            title="Play / pause (Space)"
            disabled={!ready}
            onClick={toggle}
          >
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </button>
          <button
            aria-label="Next pose"
            title="Next pose"
            disabled={frame === end}
            onClick={() => seek(next)}
          >
            <StepForward />
          </button>
          <button
            className="rig-boundary"
            aria-label="Last frame"
            title="Last frame"
            onClick={() => seek(end)}
          >
            <SkipForward />
          </button>
        </div>
        <div className="rig-playback-position" data-occupied={occupied}>
          <input
            type="number"
            aria-label="Current frame"
            title="Current frame"
            min={0}
            max={end}
            step={1}
            inputMode="numeric"
            value={entry ?? shown}
            onChange={(e) => {
              const value = e.currentTarget.value;
              setEntry(value);
              if (value !== '' && Number.isFinite(+value))
                seek(Math.max(0, Math.min(end, Math.round(+value))));
            }}
            onBlur={() => setEntry(undefined)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
            }}
          />
          <span>/</span>
          <span title="End frame">{end}</span>
        </div>
        <div className="rig-playback-edit" role="group" aria-label="Pose keys">
          <button
            className="rig-add-pose"
            onClick={keyPose}
            disabled={keyed || !ready}
            aria-label={keyed ? 'Pose keyed' : 'Add pose'}
            title={keyed ? 'Pose keyed' : 'Add pose'}
          >
            <Diamond fill={keyed ? 'currentColor' : 'none'} />
            <span>{keyed ? 'Keyed' : 'Add pose'}</span>
          </button>
          <button aria-label="Remove pose" title="Remove pose" disabled={!keyed} onClick={remove}>
            <Trash2 />
          </button>
        </div>
        <div className="rig-playback-track">
          <input
            ref={scrub}
            type="range"
            aria-label="Motion frame"
            title="Scrub motion. Shift + arrow keys move a keyed pose."
            min={0}
            max={end}
            step={1}
            value={shown}
            onChange={(e) => {
              if (!drag.current) seek(+e.target.value);
            }}
            onKeyDown={(e) => keyboard(e, frame)}
          />
          <div className="rig-playback-rail" ref={rail}>
            <span className="rig-playback-fill" style={{ width: position(shown) }} />
            <span className="rig-playback-thumb" style={{ left: position(shown) }} />
            {keys.map(({ frame: f }, i) => {
              const moving = f === source;
              const gap = Math.min(
                f - (keys[i - 1]?.frame ?? -end),
                (keys[i + 1]?.frame ?? 2 * end) - f,
              );
              return (
                <button
                  key={f}
                  className="rig-pose-marker"
                  aria-label={'Pose at frame ' + f}
                  title={'Pose at frame ' + f + ' · Drag to move'}
                  aria-current={f === frame ? 'true' : undefined}
                  data-moving={moving}
                  data-occupied={moving && occupied}
                  tabIndex={f === frame ? 0 : -1}
                  style={{
                    left: position(moving ? shown : f),
                    width: 'min(var(--hit), ' + position(gap) + ')',
                  }}
                  onPointerDown={(e) => begin(e, f)}
                  onPointerMove={move}
                  onPointerUp={finish}
                  onPointerCancel={cancel}
                  onLostPointerCapture={cancel}
                  onKeyDown={(e) => keyboard(e, f)}
                  onClick={(e) => {
                    if (!e.detail) seek(f);
                  }}
                />
              );
            })}
          </div>
        </div>
        <span className="rig-playback-stats">
          {keys.length} {keys.length === 1 ? 'key' : 'keys'}
          <span>{doc.settings.fps} fps</span>
        </span>
      </div>
    </section>
  );
}

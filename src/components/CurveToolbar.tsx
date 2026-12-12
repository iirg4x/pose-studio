import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeftRight,
  ArrowUpDown,
  BoxSelect,
  Check,
  ClipboardPaste,
  Copy,
  Focus,
  Grid3X3,
  Hand,
  Layers2,
  ListChecks,
  LockKeyhole,
  Maximize2,
  MoreHorizontal,
  PanelLeft,
  Plus,
  Scissors,
  SlidersHorizontal,
  Trash2,
  UnlockKeyhole,
  Waves,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import { studio } from '../core/store';
import {
  channelColor,
  channelUnit,
  CHANNEL_LABELS,
  type Channel,
  type CurveKey,
} from '../core/curves';
import { interpolationChoicesFor } from './interpolationOptions';
import { useTransientPopover } from '../hooks/transientPopover';
import { MotionPresence } from './Motion';
import { ScrubNumber } from './ScrubNumber';
import './curve-toolbar.css';

type Axis = 'x' | 'y';
type Action = {
  icon: LucideIcon;
  label: string;
  caption?: string;
  pair?: 'zoom' | 'clipboard' | 'inspect';
  title?: string;
  pressed?: boolean;
  disabled?: boolean;
  run: () => void;
};
type Props = {
  width: number;
  channel: Channel;
  bone: string;
  viewSwitch?: ReactNode;
  tracks?: boolean;
  toggleTracks: () => void;
  tool: 'box' | 'pan';
  setTool: (tool: 'box' | 'pan') => void;
  multi: boolean;
  toggleMulti: () => void;
  locked: boolean;
  toggleLock: () => void;
  compare: boolean;
  toggleCompare: () => void;
  guides: boolean;
  toggleGuides: () => void;
  fit: () => void;
  zoom: (factor: number) => void;
  reduce: () => void;
  insert: () => void;
  copy: () => void;
  paste: () => void;
  canPaste: boolean;
  inspecting: 'key' | 'modifiers' | null;
  inspect: (panel: 'key' | 'modifiers') => void;
  selected: number[];
  active?: CurveKey;
  mixed: boolean;
  frame: (n: number) => void;
  value: (n: number) => void;
  axis: Axis | null;
  dragAxis?: Axis;
  setAxis: (axis: Axis | null) => void;
  fitSelection: () => void;
  clear: () => void;
  remove: () => void;
  selectAll: () => void;
};

function Field({
  axis,
  active,
  dragAxis,
  setAxis,
  unit,
  change,
  value,
}: {
  axis: Axis;
  active: Axis | null;
  dragAxis?: Axis;
  setAxis: (axis: Axis | null) => void;
  unit: string;
  change: (v: number) => void;
  value: number;
}) {
  const time = axis === 'x',
    Icon = time ? ArrowLeftRight : ArrowUpDown;
  return (
    <div className="graph-field" data-moving={dragAxis === axis || undefined}>
      <button
        aria-pressed={active === axis}
        aria-label={time ? 'Move curve keys in time only' : 'Move curve key values only'}
        title={time ? 'Move in time only' : 'Move values only'}
        onClick={() => setAxis(active === axis ? null : axis)}
      >
        <Icon size={16} />
      </button>
      <ScrubNumber
        aria-label={time ? 'Selected key frame' : 'Selected key value'}
        type="number"
        step={time ? 1 : 0.1}
        value={Number(value.toFixed(4))}
        onFocus={() => studio.beginGesture()}
        onBlur={() => studio.endGesture()}
        onChange={(e) => {
          const n = e.currentTarget.valueAsNumber;
          if (Number.isFinite(n)) change(n);
        }}
      />
      <small>{unit}</small>
    </div>
  );
}

export function CurveToolbar(p: Props) {
  const [open, setOpen] = useState(false),
    trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null);
  const popover = useTransientPopover({
    owner: 'curve-tools',
    open,
    onClose: () => setOpen(false),
    rootRef: menu,
    triggerRef: trigger,
  });
  useLayoutEffect(() => {
    if (!open) return;
    function position() {
      const node = menu.current,
        button = trigger.current;
      if (!node || !button) return;
      const r = button.getBoundingClientRect();
      const edge = 8,
        gap = 6;
      const above = r.top - gap - edge;
      const below = innerHeight - r.bottom - gap - edge;
      // Constrain long lists before placing them so the toggle stays reachable.
      node.style.setProperty('--graph-room', Math.max(44, above, below) + 'px');
      const height = node.offsetHeight;
      const timelineTop = button.closest('.timeline')?.getBoundingClientRect().top;
      // Leave the curve and playback controls visible whenever the menu fits above the timeline.
      const top =
        timelineTop != null && timelineTop >= height + gap + edge
          ? timelineTop - height - gap
          : below >= height || below > above
            ? r.bottom + gap
            : r.top - height - gap;
      node.style.left =
        Math.max(edge, Math.min(innerWidth - node.offsetWidth - edge, r.right - node.offsetWidth)) +
        'px';
      node.style.top = Math.max(edge, top) + 'px';
    }
    position();
    const observer = new ResizeObserver(position);
    if (menu.current) observer.observe(menu.current);
    const timeline = trigger.current?.closest('.timeline');
    if (timeline) observer.observe(timeline);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [open, p.width]);
  const { active, channel, selected, width } = p;
  const unit = channelUnit(channel),
    label = CHANNEL_LABELS[channel],
    color = channelColor(channel);
  const inspect: Action = {
    icon: SlidersHorizontal,
    label: 'Curve key and tangent properties',
    caption: 'Edit key',
    pair: 'inspect',
    title: 'Key and tangent properties',
    pressed: p.inspecting === 'key',
    run: () => p.inspect('key'),
  };
  const modifiers: Action = {
    icon: Waves,
    label: 'Curve modifiers',
    caption: 'Modifiers',
    pair: 'inspect',
    pressed: p.inspecting === 'modifiers',
    run: () => p.inspect('modifiers'),
  };
  const multi: Action = {
    icon: ListChecks,
    label: 'Multi select curve keys',
    pressed: p.multi,
    run: p.toggleMulti,
  };
  const add: Action = {
    icon: Plus,
    label: 'Add channel key',
    title: 'Add key at playhead (K)',
    run: p.insert,
  };
  const fit: Action = {
    icon: Maximize2,
    label: 'Fit curve',
    title: 'Fit curve (Home)',
    run: p.fit,
  };
  const fitSelected: Action = {
    icon: Focus,
    label: 'Fit selected curve keys',
    title: 'Fit selected keys (F)',
    run: p.fitSelection,
  };
  const tools: Action[] = [
    {
      icon: BoxSelect,
      label: 'Box select curve keys',
      title: 'Box select (B)',
      pressed: p.tool === 'box',
      run: () => p.setTool('box'),
    },
    {
      icon: Hand,
      label: 'Pan curve graph',
      pressed: p.tool === 'pan',
      run: () => p.setTool('pan'),
    },
  ];
  const lock: Action = {
    icon: p.locked ? LockKeyhole : UnlockKeyhole,
    label: 'Lock new keys on this curve',
    caption: 'Lock new keys',
    pressed: p.locked,
    run: p.toggleLock,
  };
  const select: Action = {
    icon: ListChecks,
    label: 'Select all curve keys',
    caption: 'Select all keys',
    title: 'Select all (A)',
    run: p.selectAll,
  };
  const cleanup: Action = { icon: Scissors, label: 'Clean up curve', run: p.reduce };
  const remove: Action = {
    icon: Trash2,
    label: 'Delete channel keys',
    title: 'Delete selected keys',
    run: p.remove,
  };
  const clipboard: Action[] = [
    {
      icon: Copy,
      label: 'Copy curve keys',
      caption: 'Copy',
      pair: 'clipboard',
      disabled: !active,
      run: p.copy,
    },
    {
      icon: ClipboardPaste,
      label: 'Paste curve keys',
      caption: 'Paste',
      pair: 'clipboard',
      disabled: !p.canPaste,
      run: p.paste,
    },
  ];
  const view: Action[] = [
    {
      icon: Layers2,
      label: 'Compare sibling axes',
      caption: 'Compare axes',
      pressed: p.compare,
      run: p.toggleCompare,
    },
    {
      icon: Grid3X3,
      label: 'Show curve guides',
      caption: 'Show guides',
      pressed: p.guides,
      run: p.toggleGuides,
    },
    {
      icon: ZoomIn,
      label: 'Zoom in curve',
      caption: 'Zoom in',
      pair: 'zoom',
      run: () => p.zoom(0.5),
    },
    {
      icon: ZoomOut,
      label: 'Zoom out curve',
      caption: 'Zoom out',
      pair: 'zoom',
      run: () => p.zoom(2),
    },
  ];
  const clear: Action = { icon: BoxSelect, label: 'Clear curve selection', run: p.clear };
  // Reserve a stable height while selecting and dragging. Each command has one
  // location, determined from the graph column rather than the entire window.
  const fields = !!active && width >= 306;
  const always = active
    ? [
        inspect,
        multi,
        fitSelected,
        add,
        ...tools,
        remove,
        ...clipboard,
        modifiers,
        fit,
        lock,
        ...view,
        cleanup,
      ]
    : [add, multi, fit, ...tools, inspect, modifiers, lock, ...view, cleanup, ...clipboard];
  const showPicker = active && width >= 562;
  const capacity = Math.min(
    7,
    Math.max(
      0,
      Math.floor(
        (width -
          (fields ? 207 : 0) -
          (showPicker ? 132 : 0) -
          (width >= 458 ? 168 : fields ? 108 : 146)) /
          48,
      ),
    ),
  );
  const visible = always.slice(0, capacity);
  const locks: Action[] =
    active && !fields
      ? [
          {
            icon: ArrowLeftRight,
            label: 'Move curve keys in time only',
            pressed: p.axis === 'x',
            run: () => p.setAxis(p.axis === 'x' ? null : 'x'),
          },
          {
            icon: ArrowUpDown,
            label: 'Move curve key values only',
            pressed: p.axis === 'y',
            run: () => p.setAxis(p.axis === 'y' ? null : 'y'),
          },
        ]
      : [];
  const overflow = [...(active ? [clear] : []), select, ...locks, ...always.slice(capacity)];
  const action = (
    { icon: Icon, label, caption, title, pressed, disabled, run }: Action,
    inMenu = false,
  ) => (
    <button
      type="button"
      key={label}
      title={title ?? label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      className={Icon === Trash2 ? 'danger' : undefined}
      onClick={() => {
        if (inMenu) popover.close();
        run();
      }}
    >
      <Icon size={16} />
      {inMenu && <span>{caption ?? label}</span>}
      {inMenu && pressed && <Check className="graph-option-check" size={16} aria-hidden />}
    </button>
  );
  const mode = active && (p.mixed ? 'mixed' : active.interpolation);
  return (
    <div className="graph-bar" role="group" aria-label="Curve tools">
      {p.viewSwitch}
      <button
        className="graph-channel"
        title={p.bone + ' / ' + label + ' (' + unit + ')'}
        aria-label={p.tracks ? 'Hide bone channels' : 'Show bone channels'}
        aria-pressed={p.tracks}
        onClick={p.toggleTracks}
        disabled={p.tracks === undefined}
      >
        <PanelLeft size={16} />
        <span style={{ color }}>
          {width < 458 && active
            ? label.replace('Position ', 'P ').replace('Rotation ', 'R ')
            : label}
        </span>
        {!active && width >= 422 && <small>{unit}</small>}
      </button>
      {fields && (
        <>
          <Field
            axis="x"
            active={p.axis}
            setAxis={p.setAxis}
            dragAxis={p.dragAxis}
            value={active.frame}
            unit="f"
            change={p.frame}
          />
          <Field
            axis="y"
            active={p.axis}
            setAxis={p.setAxis}
            dragAxis={p.dragAxis}
            value={active.value}
            unit={unit}
            change={p.value}
          />
        </>
      )}
      {showPicker && mode && (
        <select
          className="graph-interpolation"
          aria-label="Selected key interpolation"
          value={mode}
          onChange={(e) =>
            studio.setCurveInterpolation(
              channel,
              selected,
              e.target.value as CurveKey['interpolation'],
            )
          }
        >
          {(mode === 'loop' || mode === 'mixed') && (
            <option disabled value={mode}>
              {mode === 'loop' ? 'Loop' : 'Mixed'}
            </option>
          )}
          {interpolationChoicesFor(mode === 'loop' ? 'mixed' : mode).map((item) => (
            <option value={item.value} key={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      )}
      {active && selected.length > 1 && width > 810 && <small>{selected.length} keys</small>}
      <div className="graph-actions">{visible.map((a) => action(a))}</div>
      <button
        ref={trigger}
        aria-expanded={open}
        aria-label="Curve view options"
        title="More curve tools"
        onClick={() => {
          if (!open) popover.announce();
          setOpen(!open);
        }}
      >
        <MoreHorizontal size={17} />
      </button>
      {createPortal(
        <MotionPresence show={open}>
          <div
            ref={menu}
            role="group"
            className="curve-view-menu graph-overflow"
            data-editor-overlay
            aria-label="Curve view options"
          >
            <strong>
              {p.bone} / {label}
            </strong>
            {active && (
              <small>
                {selected.length} selected · Frame {active.frame} ·{' '}
                {Number(active.value.toFixed(4))} {unit}
              </small>
            )}
            {overflow.map((a, i) => {
              if (!a.pair) return action(a, true);
              if (overflow[i - 1]?.pair === a.pair) return null;
              const next = overflow[i + 1];
              if (next?.pair !== a.pair) return action(a, true);
              return (
                <div className="graph-option-pair" key={a.pair}>
                  {action(a, true)}
                  {action(next, true)}
                </div>
              );
            })}
          </div>
        </MotionPresence>,
        document.body,
      )}
    </div>
  );
}

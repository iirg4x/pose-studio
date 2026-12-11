import { mirrorDriver } from '../core/liveMirror';
import { MirrorDriverNotice } from './AnimationMirror';
import { FootPoseTools } from './FootPoseTools';
import { MotionPresence, Collapse } from './Motion';
import { useEffect, useRef, useState, useId, type RefObject } from 'react';
import {
  ArrowDownToLine,
  Copy,
  ClipboardPaste,
  FlipHorizontal2,
  LocateFixed,
  Move,
  Move3D,
  RotateCw,
  RotateCcw,
  Layers,
  ChevronDown,
  Check,
  Plus,
  Pin,
  Diamond,
  SlidersHorizontal,
  MoreHorizontal,
} from 'lucide-react';
import { useStudioChrome, usePresence } from '../hooks';
import { CONTROLS } from '../core/controls';
import { mirrorDestination } from '../core/mirrorPose';
import { studio } from '../core/store';
import { controlLabel } from '../core/model';
import { activeAnimationLayer, editLayerAllowed } from '../core/layers';
import { consumeSceneDismiss, useTransientPopover } from '../hooks/transientPopover';
import { TransformOptions } from './TransformOptions';
import './controller-ribbon.css';

// The touch shelf stays outside the canvas. Follow activity without measuring
// every open panel or chasing the projected control during camera movement.
function useShelfActivity(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const update = (event: Event) => {
      const el = ref.current;
      if (!el) return;
      const { dragging, playing, scrubbing } = (
        event as CustomEvent<{
          dragging: boolean;
          playing: boolean;
          scrubbing: boolean;
        }>
      ).detail;
      const hidden = !!(dragging || playing || scrubbing);
      if (el.dataset.anchorHidden === String(hidden)) return;
      el.dataset.anchorHidden = String(hidden);
      el.dataset.anchorVisible = String(!hidden);
    };
    window.addEventListener('pose-selection-anchor', update);
    window.dispatchEvent(new Event('pose-request-selection-anchor'));
    return () => window.removeEventListener('pose-selection-anchor', update);
  }, [ref, enabled]);
}

export function ActiveLayer() {
  const menuId = useId(),
    s = useStudioChrome({ frame: 'none' }),
    [open, setOpen] = useState(false),
    root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    popover = useTransientPopover({
      owner: 'active-layer',
      open,
      onClose: () => setOpen(false),
      rootRef: root,
      triggerRef: trigger,
    });
  const p = s.project;
  if (!p || s.retargetMode) return null;
  const layer = activeAnimationLayer(p),
    name = layer?.name ?? (p.bodyBase ? 'Animation corrections' : 'Base animation');
  return (
    <div className="active-layer-control" ref={root} data-editor-overlay>
      <button
        ref={trigger}
        className="desktop-header-trigger active-layer-trigger"
        aria-label={'Active layer: ' + name}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          if (open) setOpen(false);
          else {
            popover.announce();
            setOpen(true);
          }
        }}
      >
        <small className="context-flair attached-flair">Editing layer</small>
        <Layers size={18} />
        <strong>{name}</strong>
        <ChevronDown className="header-chevron" size={15} />
      </button>
      <MotionPresence show={open}>
        <section id={menuId} className="active-layer-menu" aria-label="Animation layers">
          <header className="context-flair">Layers</header>
          {[
            ...(p.layers ?? [
              { id: 'base', name, kind: 'base', static: false, enabled: true, weight: 1 },
            ]),
          ]
            .reverse()
            .map((l) => (
              <button
                key={l.id}
                data-layer-kind={l.kind}
                aria-pressed={l.id === (layer?.id ?? 'base')}
                onClick={() => {
                  if (p.layers) studio.selectLayer(l.id);
                  setOpen(false);
                }}
              >
                {l.kind === 'pose' || l.static ? <Pin size={16} /> : <Diamond size={16} />}
                <span>
                  <strong>{l.name}</strong>
                  <small>
                    {l.kind === 'pose' || l.static
                      ? 'Pose · whole animation'
                      : l.kind === 'base'
                        ? 'Base animation'
                        : 'Adjustment · keyed'}
                    {!l.enabled ? ' · hidden' : l.weight === 0 ? ' · zero weight' : ''}
                  </small>
                </span>
                {l.id === (layer?.id ?? 'base') && <Check size={16} />}
              </button>
            ))}
          <footer>
            <button
              onClick={() => {
                studio.addLayer('pose');
                setOpen(false);
              }}
            >
              <Plus size={16} />
              Pose layer
            </button>
            <button
              onClick={() => {
                studio.addLayer('additive');
                setOpen(false);
              }}
            >
              <Plus size={16} />
              Keyed layer
            </button>
          </footer>
        </section>
      </MotionPresence>
    </div>
  );
}
export function PoseActions({
  mirror,
  pasteMirrored,
  presentation = 'ribbon',
}: {
  mirror: () => void;
  pasteMirrored: () => void;
  presentation?: 'ribbon' | 'rail';
}) {
  const ribbon = useRef<HTMLElement>(null);
  const morePanelId = useId();
  const [footToolsOpen, setFootToolsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const live = useStudioChrome({ frame: 'none' }),
    visible = !!live.project && !!live.selection.length && !live.gameView && !live.retargetMode;
  const presence = usePresence(visible ? live : null),
    s = presence.value,
    p = s?.project;
  useShelfActivity(ribbon, presentation === 'ribbon' && !!p);
  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      // The TransformOptions menu is portaled to body. Treat it as part of
      // More so selecting orientation/pivot never dismisses its parent menu.
      if (
        ribbon.current?.contains(target) ||
        target?.closest('.transform-popover') ||
        document.querySelector('.transform-options button[aria-expanded="true"]')
      )
        return;
      // Consume only scene-canvas presses while dismissing. Other panels keep
      // receiving their own pointer event so they can open immediately.
      consumeSceneDismiss(event);
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      const transformOpen =
        !!ribbon.current?.querySelector('.transform-options button[aria-expanded="true"]') ||
        !!document.querySelector('.transform-popover:not([data-state="closing"])');
      // Let the nested transform menu consume Escape first. Its own capture
      // listener closes the portal and restores focus to its trigger; a second
      // Escape then closes More, even though focus is back on that trigger.
      if (transformOpen) return;
      event.preventDefault();
      event.stopPropagation();
      setMoreOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [moreOpen]);
  if (!s || !p) return null;
  const count = s.selection.length,
    editable = count > 0 && s.selection.some((id) => editLayerAllowed(p, id)),
    mirrored = s.selection.some((id) => !!mirrorDestination(id)),
    mirrorNotice = s.selection.length === 1 && mirrorDriver(p, s.selected);
  if (presentation === 'rail') {
    return (
      <section
        data-motion="context"
        data-state={presence.exiting ? 'closing' : 'open'}
        inert={presence.exiting || undefined}
        aria-hidden={presence.exiting || undefined}
        ref={ribbon}
        className="controller-ribbon-rail"
        aria-label="Selected pose tools"
        data-editor-overlay
      >
        {mirrorNotice ? (
          <MirrorDriverNotice project={p} id={s.selected} />
        ) : (
          <div className="controller-rail-body">
            <div className="controller-rail-group" role="group" aria-label="Transform mode">
              <button
                type="button"
                aria-label="Move controls"
                aria-pressed={s.mode === 'translate'}
                title="Move controls"
                onClick={() => studio.patch({ mode: 'translate' })}
              >
                <Move size={17} />
                <span>Move</span>
              </button>
              <button
                type="button"
                aria-label="Rotate controls"
                aria-pressed={s.mode === 'rotate'}
                title="Rotate controls"
                onClick={() => studio.patch({ mode: 'rotate' })}
              >
                <RotateCw size={17} />
                <span>Rotate</span>
              </button>
            </div>
            <div
              className="controller-rail-group controller-rail-transform"
              role="group"
              aria-label="Transform options"
            >
              <TransformOptions compact />
            </div>
            <div className="controller-rail-group" role="group" aria-label="Pose clipboard">
              <button
                type="button"
                aria-label="Copy pose"
                title="Copy pose"
                disabled={!count}
                onClick={() => studio.copySelectedPose()}
              >
                <Copy size={17} />
                <span>Copy</span>
              </button>
              {s.clipboard && (
                <button
                  type="button"
                  aria-label="Paste pose"
                  title="Paste pose"
                  disabled={!editable}
                  onClick={() => studio.pastePose(s.clipboard!, true)}
                >
                  <ClipboardPaste size={17} />
                  <span>Paste</span>
                </button>
              )}
              {s.clipboard &&
                Object.keys(s.clipboard.poses).some(
                  (id) => !!mirrorDestination(id as keyof typeof s.clipboard.poses),
                ) && (
                  <button
                    type="button"
                    aria-label="Paste mirrored pose"
                    title="Paste mirrored pose"
                    disabled={!editable || s.clipboard.layer !== p.editing}
                    onClick={pasteMirrored}
                  >
                    <FlipHorizontal2 size={17} />
                    <span>Paste mirrored</span>
                  </button>
                )}
              {mirrored && (
                <button
                  type="button"
                  aria-label="Mirror pose to opposite side"
                  title="Mirror selected controls to the opposite side; selecting both sides swaps them"
                  disabled={!editable}
                  onClick={mirror}
                >
                  <FlipHorizontal2 size={17} />
                  <span>Mirror</span>
                </button>
              )}
            </div>
            <div
              className="controller-rail-group"
              role="group"
              aria-label="Pose reset and grounding"
            >
              {s.selection.some((id) => CONTROLS[id].kind !== 'pivot') && (
                <button
                  type="button"
                  aria-label="Reset location"
                  title="Reset selected controllers to their rest location"
                  disabled={!editable}
                  onClick={() => studio.resetSelected('location')}
                >
                  <LocateFixed size={17} />
                  <span>Reset location</span>
                </button>
              )}
              <button
                type="button"
                aria-label="Reset rotation"
                title="Reset selected controllers to their rest rotation"
                disabled={!editable}
                onClick={() => studio.resetSelected('rotation')}
              >
                <RotateCcw size={17} />
                <span>Reset rotation</span>
              </button>
              {s.selection.some((id) => id !== 'camera') && (
                <button
                  type="button"
                  aria-label="Ground and key selected controls"
                  title="Place on the floor and key this pose"
                  disabled={!editable}
                  onClick={() => window.dispatchEvent(new Event('pose-ground-selection'))}
                >
                  <ArrowDownToLine size={17} />
                  <span>Ground</span>
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    );
  }
  return (
    <section
      data-motion="context"
      data-state={presence.exiting ? 'closing' : 'open'}
      inert={presence.exiting || undefined}
      aria-hidden={presence.exiting || undefined}
      ref={ribbon}
      className="controller-ribbon"
      aria-label="Selected pose actions"
      data-editor-overlay
      data-ribbon-density="compact"
      data-more-open={moreOpen ? 'true' : undefined}
    >
      {mirrorNotice ? (
        <MirrorDriverNotice project={p} id={s.selected} />
      ) : (
        <>
          <div
            className="controller-ribbon-compact-row"
            role="group"
            aria-label="Quick pose actions"
          >
            <div
              className="pose-action-context context-flair"
              title={
                (s.selection.length === 1
                  ? controlLabel(s.selected, p)
                  : s.selection.length + ' controls') +
                ' · ' +
                (s.autoKey ? 'Auto key on' : 'Unkeyed preview')
              }
            >
              <i
                className={s.autoKey ? 'auto-key-on' : 'unkeyed-preview'}
                role="img"
                aria-label={s.autoKey ? 'Auto key on' : 'Unkeyed preview'}
              />
              <strong>
                {s.selection.length === 1
                  ? controlLabel(s.selected, p)
                  : s.selection.length + ' controls'}
              </strong>
            </div>
            <button
              className="controller-ribbon-compact-mode"
              aria-label="Move controls"
              aria-pressed={s.mode === 'translate'}
              title="Move controls"
              onClick={() => studio.patch({ mode: 'translate' })}
            >
              <Move3D size={16} />
              <span>Move</span>
            </button>
            <button
              className="controller-ribbon-compact-mode"
              aria-label="Rotate controls"
              aria-pressed={s.mode === 'rotate'}
              title="Rotate controls"
              onClick={() => studio.patch({ mode: 'rotate' })}
            >
              <RotateCw size={16} />
              <span>Rotate</span>
            </button>
            <button
              className="controller-ribbon-properties"
              aria-label="Open control properties"
              title="Control properties"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent('pose-open-properties', { detail: { ids: s.selection } }),
                );
                setMoreOpen(false);
              }}
            >
              <SlidersHorizontal size={16} />
              <span>Properties</span>
            </button>
            <button
              className="controller-ribbon-more"
              aria-label={moreOpen ? 'Close more pose actions' : 'More pose actions'}
              aria-expanded={moreOpen}
              aria-controls={morePanelId}
              onClick={() => setMoreOpen((open) => !open)}
            >
              <MoreHorizontal size={18} />
              <span>More</span>
            </button>
          </div>
          <div
            id={morePanelId}
            className="controller-ribbon-more-panel"
            role={moreOpen ? 'dialog' : undefined}
            aria-label="More pose actions"
          >
            <div className="controller-ribbon-body">
              <div className="controller-ribbon-primary">
                <div className="controller-ribbon-transform">
                  <TransformOptions compact />
                </div>
              </div>
              <div className="controller-ribbon-commands" role="group" aria-label="Pose commands">
                <div
                  className="controller-ribbon-command-group controller-ribbon-command-group-clipboard"
                  role="group"
                  aria-label="Clipboard and mirror commands"
                >
                  <button
                    aria-label="Copy pose"
                    title="Copy pose"
                    disabled={!count}
                    onClick={() => studio.copySelectedPose()}
                  >
                    <Copy size={18} />
                    <span>Copy</span>
                  </button>
                  {s.clipboard && (
                    <button
                      aria-label="Paste pose"
                      title="Paste pose"
                      disabled={!s.clipboard || !editable}
                      onClick={() => studio.pastePose(s.clipboard, true)}
                    >
                      <ClipboardPaste size={18} />
                      <span>Paste</span>
                    </button>
                  )}
                  {s.clipboard &&
                    Object.keys(s.clipboard.poses).some(
                      (id) => !!mirrorDestination(id as keyof typeof s.clipboard.poses),
                    ) && (
                      <button
                        aria-label="Paste mirrored pose"
                        title="Paste mirrored pose"
                        disabled={!editable || s.clipboard.layer !== p.editing}
                        onClick={pasteMirrored}
                      >
                        <FlipHorizontal2 size={18} />
                        <span>Paste mirrored</span>
                      </button>
                    )}
                  {mirrored && (
                    <button
                      aria-label="Mirror pose to opposite side"
                      title="Mirror selected controls to the opposite side; selecting both sides swaps them"
                      disabled={!mirrored || !editable}
                      onClick={mirror}
                    >
                      <FlipHorizontal2 size={18} />
                      <span>Mirror</span>
                    </button>
                  )}
                </div>
                <div
                  className="controller-ribbon-command-group controller-ribbon-command-group-reset"
                  role="group"
                  aria-label="Reset and grounding commands"
                >
                  {s.selection.some((id) => CONTROLS[id].kind !== 'pivot') && (
                    <button
                      type="button"
                      className="pose-reset-command"
                      title="Reset selected controllers to their rest location"
                      aria-label="Reset location"
                      disabled={!editable}
                      onClick={() => studio.resetSelected('location')}
                    >
                      <Move size={18} />
                      <span>Reset location</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="pose-reset-command"
                    title="Reset selected controllers to their rest rotation"
                    aria-label="Reset rotation"
                    disabled={!editable}
                    onClick={() => studio.resetSelected('rotation')}
                  >
                    <RotateCcw size={18} />
                    <span>Reset rotation</span>
                  </button>
                  {s.selection.some((id) => id !== 'camera') && (
                    <button
                      type="button"
                      aria-label="Ground and key selected controls"
                      title="Place on the floor and key this pose"
                      disabled={!editable}
                      onClick={() => window.dispatchEvent(new Event('pose-ground-selection'))}
                    >
                      <ArrowDownToLine size={18} />
                      <span>Ground</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
            {s.selection.length === 1 && /^(foot|ankle|toe|heel|ball)_[lr]$/.test(s.selected) && (
              <>
                <button
                  className="controller-ribbon-foot-disclosure"
                  aria-expanded={footToolsOpen}
                  onClick={() => {
                    setFootToolsOpen(!footToolsOpen);
                  }}
                >
                  Foot contacts & pivots
                  <ChevronDown size={16} />
                </button>
                <Collapse open={footToolsOpen}>
                  <FootPoseTools id={s.selected} />
                </Collapse>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

import { PoseSequence } from './PoseSequence';
import { DeleteAnimationDialog } from './DeleteAnimationDialog';
import { Collapse, MotionPresence, MotionOverlay } from './Motion';
import { isTouch as isAndroid } from '../platform/storage';
import { RenameAnimationDialog } from './RenameAnimationDialog';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Search,
  Plus,
  X,
  Copy,
  ClipboardPaste,
  Library,
  BookmarkPlus,
  Trash2,
  Camera,
  PersonStanding,
  Save,
} from 'lucide-react';
import { studio } from '../core/store';
import { useStudioChrome, usePresence } from '../hooks';
import { AnimationBrowser } from './AnimationBrowser';
import { AnimationMenu } from './AnimationMenu';
import { InlineName } from './InlineName';
import { useLibraryDisclosure } from './useLibraryDisclosure';
import './animation-library.css';
const sections = ['animations', 'poses', 'sequence'] as const;
export function AnimationBar({
  create,
  embedded = false,
  visible = true,
  onClose,
}: {
  create: () => void;
  importClips?: () => void;
  embedded?: boolean;
  visible?: boolean;
  onClose?: () => void;
}) {
  const s = useStudioChrome({ frame: 'none' }),
    [panel, setPanel] = useState<(typeof sections)[number] | null>(embedded ? 'animations' : null),
    [poseQuery, setPoseQuery] = useState(''),
    [poseName, setPoseName] = useState(''),
    [poseFormOpen, setPoseFormOpen] = useState(false),
    [scope, setScope] = useState<'rig' | 'control'>('rig'),
    [deleting, setDeleting] = useState<string | null>(null),
    [removing, setRemoving] = useState<string | null>(null),
    [renaming, setRenaming] = useState<string | null>(null),
    [context, setContext] = useState<{ id: string; x: number; y: number } | null>(null),
    root = useRef<HTMLDivElement>(null),
    poseForm = useRef<HTMLFormElement>(null);
  useLibraryDisclosure(visible && poseFormOpen && panel === 'poses', poseForm);
  const panelId = useId();
  const libraryPresence = usePresence(visible && panel === 'animations' ? true : null),
    contextPresence = usePresence(context),
    deletingPresence = usePresence(deleting);
  const w = s.workspace;
  const cancelRename = useCallback(() => setRenaming(null), []);
  const focusTab = (id: string) =>
    requestAnimationFrame(() => {
      root.current
        ?.querySelector<HTMLButtonElement>(
          '[data-animation-id="' + CSS.escape(id) + '"] [role=tab]',
        )
        ?.focus();
    });
  const closePanel = () => {
    if (embedded) {
      onClose?.();
      return;
    }
    setPanel(null);
    requestAnimationFrame(() => {
      if (!document.querySelector('[role=dialog]'))
        root.current?.querySelector<HTMLButtonElement>('.library-toggle')?.focus();
    });
  };
  useEffect(() => {
    if (!visible || (!panel && !context)) return;
    const close = (e: PointerEvent) => {
      if (
        !root.current?.contains(e.target as Node) &&
        !(e.target as HTMLElement).closest('.animation-context-menu')
      ) {
        if (!embedded) setPanel(null);
        setContext(null);
      }
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!embedded) setPanel(null);
        setContext(null);
      }
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', escape);
    };
  }, [panel, context, embedded, visible]);
  useEffect(() => {
    root.current
      ?.querySelector('.animation-tab.active')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [w?.activeId, w?.openIds.length]);
  if (!w || !s.project) return <div className="animation-bar" />;
  const clips = embedded
    ? w.clips
    : w.clips.map((c) => (c.id === w.activeId ? { ...c, project: s.project!, frame: s.frame } : c));
  const query = poseQuery.trim().toLocaleLowerCase();
  const poses =
    visible && panel === 'poses' && query
      ? w.poses.filter((p) => p.name.toLocaleLowerCase().includes(query))
      : w.poses;
  const beginRename = (id: string) => {
    // Embedded desktop keeps the scene's active animation stable while the
    // library is open, so rename closed clips through the dialog instead of
    // activating them and collapsing the surrounding workspace.
    if (!embedded && !isAndroid && !studio.state.workspace?.openIds.includes(id))
      studio.activate(id);
    setContext(null);
    if (!isAndroid && !embedded) setPanel(null);
    setRenaming(id);
  };
  const nextTab = (id: string, delta: number) => {
    const i = w.openIds.indexOf(id),
      next = w.openIds[(i + delta + w.openIds.length) % w.openIds.length];
    studio.activate(next);
    focusTab(next);
  };
  const duplicate = (id: string) => {
    if (studio.state.workspace?.activeId !== id) studio.activate(id);
    studio.addAnimation({}, false, true);
    const next = studio.state.workspace?.activeId;
    if (next && next !== id) beginRename(next);
    setContext(null);
  };
  const showContext = (id: string, x: number, y: number) => setContext({ id, x, y });
  return (
    <div className="animation-bar" data-embedded-library={embedded || undefined} ref={root}>
      {embedded && (
        <div className="animation-library-toolbar">
          <div className="library-heading">
            <Library size={18} aria-hidden />
            <strong>Library</strong>
            {panel !== 'sequence' && (
              <button
                className="library-create-action"
                data-command="true"
                aria-label={panel === 'poses' ? 'Save pose' : 'Create animation'}
                title={panel === 'poses' ? 'Save current pose' : 'New animation (Ctrl N)'}
                aria-expanded={panel === 'poses' ? poseFormOpen : undefined}
                aria-controls={panel === 'poses' ? panelId + '-save-pose' : undefined}
                onClick={() => {
                  setContext(null);
                  if (panel === 'poses') setPoseFormOpen(!poseFormOpen);
                  else create();
                }}
              >
                <Plus size={16} />
                <span>{panel === 'poses' ? 'Save' : 'New'}</span>
              </button>
            )}
            <button aria-label="Close library" onClick={closePanel}>
              <X size={17} />
            </button>
          </div>
          <nav
            className="animation-library-tabs"
            role="tablist"
            aria-label="Animation library sections"
            onKeyDown={(e) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              e.stopPropagation();
              const index = sections.indexOf(panel ?? 'animations');
              const next =
                sections[
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? sections.length - 1
                      : (index + (e.key === 'ArrowLeft' ? -1 : 1) + sections.length) %
                        sections.length
                ];
              setPanel(next);
              setContext(null);
              root.current
                ?.querySelector<HTMLButtonElement>('[data-library-section="' + next + '"]')
                ?.focus();
            }}
          >
            {sections.map((section) => (
              <button
                key={section}
                id={panelId + '-' + section + '-tab'}
                role="tab"
                data-library-section={section}
                aria-selected={panel === section}
                aria-controls={panelId + '-' + section}
                tabIndex={panel === section ? 0 : -1}
                onClick={() => {
                  setPanel(section);
                  setContext(null);
                }}
              >
                {section === 'sequence' ? (
                  'Sequence'
                ) : (
                  <>
                    {section === 'animations' ? 'Clips' : 'Poses'}
                    <small aria-hidden>
                      {section === 'animations' ? w.clips.length : w.poses.length}
                    </small>
                  </>
                )}
              </button>
            ))}
          </nav>
        </div>
      )}
      {!embedded && (
        <>
          {' '}
          <button
            className={'library-toggle ' + (panel === 'animations' ? 'active' : '')}
            aria-label="Animation browser"
            aria-expanded={panel === 'animations'}
            onClick={() => {
              setContext(null);
              setPanel(panel === 'animations' && !embedded ? null : 'animations');
            }}
            title="Browse project animations"
          >
            <Library size={17} />
            <b>{clips.length}</b>
          </button>
          <div className="animation-tabs-area">
            <div className="animation-tabs" role="tablist" aria-label="Open animations">
              {w.openIds.map((id) => {
                const clip = clips.find((c) => c.id === id)!,
                  Icon = clip.project.editing === 'body' ? PersonStanding : Camera;
                return (
                  <div
                    className={'animation-tab ' + (id === w.activeId ? 'active' : '')}
                    data-animation-id={id}
                    data-layer={clip.project.editing}
                    key={id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      showContext(id, e.clientX, e.clientY);
                    }}
                  >
                    {renaming === id && !isAndroid && !embedded ? (
                      <>
                        <Icon className="tab-type-icon" size={15} />
                        <InlineName
                          name={clip.project.name}
                          save={(name) => {
                            studio.renameAnimation(id, name);
                            setRenaming(null);
                            focusTab(id);
                          }}
                          cancel={() => {
                            setRenaming(null);
                            focusTab(id);
                          }}
                        />
                      </>
                    ) : (
                      <button
                        role="tab"
                        aria-selected={id === w.activeId}
                        aria-label={clip.project.name}
                        title={
                          clip.project.name +
                          ' · ' +
                          clip.project.fps +
                          ' fps · Right-click for actions'
                        }
                        tabIndex={id === w.activeId ? 0 : -1}
                        onClick={() => {
                          setPanel(null);
                          setContext(null);
                          studio.activate(id);
                        }}
                        onDoubleClick={() => beginRename(id)}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                            e.preventDefault();
                            e.stopPropagation();
                            nextTab(id, e.key === 'ArrowRight' ? 1 : -1);
                          } else if (e.key === 'F2') {
                            e.preventDefault();
                            e.stopPropagation();
                            beginRename(id);
                          } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                            e.preventDefault();
                            const r = e.currentTarget.getBoundingClientRect();
                            showContext(id, r.left, r.bottom);
                          }
                        }}
                      >
                        <Icon className="tab-type-icon" size={15} />
                        <span className="clip-name">{clip.project.name}</span>
                      </button>
                    )}
                    <button
                      className="close-tab"
                      aria-label={'Close ' + clip.project.name + ' tab'}
                      title="Close tab · animation stays in the project"
                      onClick={() => studio.closeAnimation(id)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              className="new-animation"
              title="New animation (Ctrl N)"
              aria-label="New animation"
              onClick={() => {
                setPanel(null);
                create();
              }}
            >
              <Plus size={17} />
            </button>
          </div>
          <div className="pose-toolbar">
            <button
              aria-label="Copy selected pose"
              title="Copy selected pose (Ctrl C); Ctrl Shift C copies the whole rig"
              onClick={() => studio.copySelectedPose()}
            >
              <Copy size={15} />
            </button>
            <button
              aria-label="Paste pose"
              disabled={
                !s.clipboard ||
                (s.clipboard.scope === 'rig' && s.clipboard.layer !== s.project.editing)
              }
              title={s.clipboard ? 'Paste ' + s.clipboard.name + ' (Ctrl V)' : 'Copy a pose first'}
              onClick={() => studio.pastePose()}
            >
              <ClipboardPaste size={15} />
            </button>
            <button
              aria-label="Pose library"
              title="Pose library"
              className={panel === 'poses' ? 'active' : ''}
              aria-expanded={panel === 'poses'}
              onClick={() => {
                setContext(null);
                setPanel(panel === 'poses' ? null : 'poses');
              }}
            >
              <BookmarkPlus size={16} />
              {w.poses.length > 0 && <b>{w.poses.length}</b>}
            </button>
          </div>
        </>
      )}
      {embedded && (
        <div hidden={panel !== 'sequence'} className="sequence-slot">
          <PoseSequence
            active={visible && panel === 'sequence'}
            key={w.activeId}
            id={panelId + '-sequence'}
            close={closePanel}
            savePose={() => {
              setPanel('poses');
              setPoseFormOpen(true);
            }}
          />
        </div>
      )}
      {libraryPresence.value && (
        <AnimationBrowser
          open={visible && panel === 'animations'}
          close={closePanel}
          create={create}
          context={showContext}
          embedded={embedded}
          id={panelId + '-animations'}
        />
      )}
      {contextPresence.value && (
        <AnimationMenu
          tabs={!embedded}
          x={contextPresence.value.x}
          y={contextPresence.value.y}
          exiting={contextPresence.exiting}
          rename={() => beginRename(contextPresence.value!.id)}
          duplicate={() => duplicate(contextPresence.value!.id)}
          remove={() => {
            setDeleting(contextPresence.value!.id);
            setContext(null);
          }}
          closeTab={() => {
            studio.closeAnimation(contextPresence.value!.id);
            setContext(null);
          }}
          closeOthers={() => {
            studio.closeOtherAnimations(contextPresence.value!.id);
            setContext(null);
          }}
          dismiss={() => {
            setContext(null);
            if (embedded)
              root.current
                ?.querySelector<HTMLButtonElement>(
                  '[data-actions-for="' + CSS.escape(contextPresence.value!.id) + '"]',
                )
                ?.focus({ preventScroll: true });
            else focusTab(contextPresence.value!.id);
          }}
        />
      )}
      {deletingPresence.value && (
        <DeleteAnimationDialog
          name={clips.find((c) => c.id === deletingPresence.value)?.project.name ?? 'Animation'}
          last={clips.length === 1}
          exiting={deletingPresence.exiting}
          cancel={() => setDeleting(null)}
          remove={() => {
            studio.deleteAnimation(deletingPresence.value!);
            setDeleting(null);
          }}
        />
      )}
      <MotionOverlay show={(isAndroid || embedded) && !!renaming}>
        <RenameAnimationDialog
          name={clips.find((c) => c.id === renaming)?.project.name ?? ''}
          cancel={cancelRename}
          save={(name) => {
            studio.renameAnimation(renaming!, name);
            setRenaming(null);
          }}
        />
      </MotionOverlay>
      <MotionPresence show={visible && panel === 'poses'}>
        <section
          className="library-panel pose-library"
          aria-label="Pose library"
          id={panelId + '-poses'}
          role={embedded ? 'tabpanel' : undefined}
          aria-labelledby={embedded ? panelId + '-poses-tab' : undefined}
          data-editor-overlay
        >
          {!embedded && (
            <header className="animation-library-actions">
              <h3>Saved poses</h3>
              <button
                className="library-create-action"
                data-command="true"
                aria-expanded={poseFormOpen}
                aria-controls={panelId + '-save-pose'}
                onClick={() => setPoseFormOpen(!poseFormOpen)}
              >
                <BookmarkPlus size={16} />
                <span>Save pose…</span>
              </button>
              <button aria-label="Close pose library" onClick={closePanel}>
                <X size={16} />
              </button>
            </header>
          )}
          <Collapse open={poseFormOpen}>
            <form
              className="save-pose-form"
              id={panelId + '-save-pose'}
              ref={poseForm}
              onSubmit={(e) => {
                e.preventDefault();
                studio.savePose(poseName, scope);
                setPoseName('');
                setPoseQuery('');
                setPoseFormOpen(false);
                root.current?.querySelector<HTMLButtonElement>('.library-create-action')?.focus();
              }}
            >
              <input
                aria-label="Saved pose name"
                placeholder="Name this pose…"
                maxLength={100}
                value={poseName}
                onChange={(e) => setPoseName(e.target.value)}
              />
              <div>
                <select
                  aria-label="Save pose scope"
                  value={scope}
                  onChange={(e) => setScope(e.target.value as 'rig' | 'control')}
                >
                  <option value="rig">Whole rig + props</option>
                  <option value="control">Selected control</option>
                </select>
                <button
                  className="primary"
                  aria-label="Save pose"
                  title="Save pose"
                  disabled={!poseName.trim()}
                >
                  <Save size={15} />
                  <span>Save pose</span>
                </button>
              </div>
              <p className="library-hint">
                Applying a saved pose inserts keys at the playhead. Rig poses retain destination
                contacts and camera motion.
              </p>
            </form>
          </Collapse>
          {w.poses.length > 0 && !poseFormOpen && (
            <div className="library-search">
              <Search size={16} aria-hidden />
              <input
                aria-label="Find saved pose"
                className="library-search-input"
                placeholder="Search saved poses"
                value={poseQuery}
                onChange={(e) => setPoseQuery(e.target.value)}
              />
              {poseQuery && (
                <button aria-label="Clear pose search" onClick={() => setPoseQuery('')}>
                  <X size={16} />
                </button>
              )}
            </div>
          )}
          <div className="library-list">
            {poses.length === 0 ? (
              <div className="empty-library" role="status">
                <BookmarkPlus size={22} aria-hidden />
                <strong>{w.poses.length ? 'No matching poses' : 'No saved poses yet'}</strong>
                {!w.poses.length && <span>Use Save to keep the current pose in this project.</span>}
              </div>
            ) : (
              poses.map((pose) => (
                <div className="saved-pose-row" key={pose.id}>
                  <button
                    className="library-item"
                    disabled={pose.scope === 'rig' && pose.layer !== s.project!.editing}
                    title={
                      pose.scope === 'rig' && pose.layer !== s.project!.editing
                        ? 'Switch to ' +
                          (pose.layer === 'body' ? 'Full body' : 'First person') +
                          ' to apply this pose'
                        : 'Apply and key ' + pose.name
                    }
                    onClick={() => studio.pastePose(pose)}
                  >
                    <BookmarkPlus size={16} />
                    <span>
                      <strong>{pose.name}</strong>
                      <small>
                        {pose.layer === 'firstPerson' ? 'First person' : 'Full body'} ·{' '}
                        {pose.scope === 'rig' ? 'Rig + props' : 'Control'}
                      </small>
                    </span>
                  </button>
                  {removing === pose.id ? (
                    <div className="remove-pose-confirm">
                      <button
                        onClick={() => {
                          studio.removePose(pose.id);
                          setRemoving(null);
                        }}
                      >
                        Remove
                      </button>
                      <button onClick={() => setRemoving(null)}>Cancel</button>
                    </div>
                  ) : (
                    <button
                      className="remove-pose"
                      aria-label={'Remove pose ' + pose.name}
                      onClick={() => setRemoving(pose.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </section>
      </MotionPresence>
    </div>
  );
}

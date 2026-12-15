import { discardProjectRecoveryRecords } from './platform/projectDocuments';
import { useCompactViewport } from './hooks/compactViewport';
import { FailureNotice } from './components/FailureNotice';
import { PoseActions } from './components/PoseActions';
import { reportFailure } from './platform/feedback';
import { RecoveryNotice } from './components/RecoveryNotice';
import { UpdateProgress } from './components/UpdateProgress';
import { useModalFocus } from './hooks/modalFocus';
import { configurePwaUpdate, initializePwa, notifyPwaIdle } from './platform/pwa';
import { getRecoveryState, readRecovery, subscribeRecoveryState } from './platform/storage';
import { useSurfaceOcclusion } from './hooks/surfaceOcclusion';
import { DesktopWorkspace, useDesktopLayout } from './components/DesktopWorkspace';
import { TouchCommandMenu } from './components/TouchCommandMenu';
import type { RigCommands } from './rig/RigWorkspace';
import { MenuBar, ContextMenu, type Menu } from './components/MenuBar';
import { editorMenus } from './components/editorMenus';
import { PreviewModel } from './components/PreviewModel';
import { InstallStudio } from './components/InstallStudio';
import { PwaUpdateIndicator } from './components/PwaUpdateIndicator';
import { isPwaBuild } from './platform/pwa';
import { MotionPresence, MotionOverlay } from './components/Motion';
import { isAndroid as nativeAndroid, portablePlatform } from './platform/storage';
import { decodeProject } from '../shared/project-codec.mjs';
import { TabletWorkspace, TabletDrawer, TabletSettings } from './components/TabletWorkspace';
import type { TabletPanel } from './components/TabletWorkspace';
import { isTouch as isAndroid, writeRecovery } from './platform/storage';
import { Updates } from './components/Updates';
import { CharacterPanel, RetargetInspector, RetargetExport } from './components/RetargetPanel';
import { ProjectLoading } from './components/ProjectLoading';
import { useProjectFile } from './components/useProjectFile';
import { WindowControls } from './components/WindowControls';
import { KeyframeMenu } from './components/KeyframeMenu';
import { usePanelSizes } from './components/usePanelSizes';
import { RecentProjects } from './components/RecentProjects';
import { NewActionDialog } from './components/NewActionDialog';
import type { RigLayer } from './core/model';
import { ControlList } from './components/ControlList';
import { type ReactNode, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Waypoints,
  FolderOpen,
  Save,
  ChevronDown,
  Clapperboard,
  PersonStanding,
  Video,
  Upload,
  Check,
  LoaderCircle,
  X,
} from 'lucide-react';
import { studio } from './core/store';
import { useStudioChrome, usePresence } from './hooks';
import { claimTransientPopover, useTransientPopover } from './hooks/transientPopover';
import { SHORTCUTS, isTypingTarget } from './core/shortcuts';
import { blankProject } from './core/assets';
import { library } from './core/library';
import { Viewport } from './components/Viewport';
import { Inspector } from './components/Inspector';
import { Timeline } from './components/Timeline';
import { SequenceSession } from './components/PoseSequence';
import { AnimationBar } from './components/AnimationBar';
import { useEditorShortcuts } from './hooks/useEditorShortcuts';
import type { StudioScene } from './scene/StudioScene';
const RigWorkspace = lazy(() => import('./rig/RigWorkspace'));
const AnimationImport = lazy(() =>
  import('./components/AnimationImport').then((module) => ({ default: module.AnimationImport })),
);
const AssetLibrary = lazy(() =>
  import('./components/AssetLibrary').then((module) => ({ default: module.AssetLibrary })),
);
const RecordingDialog = lazy(() =>
  import('./components/RecordingDialog').then((module) => ({ default: module.RecordingDialog })),
);
const AndroidExportDialog = lazy(() =>
  import('./components/AndroidExportDialog').then((module) => ({
    default: module.AndroidExportDialog,
  })),
);
const ExportDialog = lazy(() =>
  import('./components/ExportDialog').then((module) => ({ default: module.ExportDialog })),
);

function ToolOverlay({ show, children }: { show: boolean; children: ReactNode }) {
  return (
    <MotionOverlay show={show}>
      <Suspense
        fallback={
          <div className="modal-backdrop" role="status">
            Loading tools...
          </div>
        }
      >
        {children}
      </Suspense>
    </MotionOverlay>
  );
}

export default function App() {
  return (
    <SequenceSession>
      <Editor />
    </SequenceSession>
  );
}
function Editor() {
  useSurfaceOcclusion();
  const compactViewport = useCompactViewport();
  const [installOpen, setInstallOpen] = useState(false);
  const installPresence = usePresence(installOpen ? true : null);
  const panels = usePanelSizes(),
    pointer = useRef({ x: innerWidth * 0.5, y: innerHeight * 0.35 });
  useEffect(() => {
    const move = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener('pointermove', move);
    return () => window.removeEventListener('pointermove', move);
  }, []);
  const [timelineExpanded, setTimelineExpanded] = useState(false);
  const [tabletPanel, setTabletPanel] = useState<TabletPanel | null>(null),
    [timelineOpen, setTimelineOpen] = useState(false);
  const panelPresence = usePresence(tabletPanel),
    timelinePresence = usePresence(timelineOpen ? true : null),
    shownPanel = panelPresence.value;

  const [rigSetup, setRigSetup] = useState(false);
  const rigActions = useRef<RigCommands>(null);
  const [rigDirty, setRigDirty] = useState(false);
  const [rigOpen, setRigOpen] = useState<boolean | null>(null);
  const [assets, setAssets] = useState(false),
    [importing, setImporting] = useState(false),
    [settingsOpen, setSettingsOpen] = useState(false);
  const [newAction, setNewAction] = useState<RigLayer | null>(null);
  const settingsDialog = useRef<HTMLElement>(null),
    helpDialog = useRef<HTMLElement>(null);
  useModalFocus({
    rootRef: settingsDialog,
    enabled: settingsOpen,
    onEscape: () => setSettingsOpen(false),
  });
  useEffect(() => {
    const open = () => setExporting(true);
    window.addEventListener('pose-export-shared', open);
    return () => window.removeEventListener('pose-export-shared', open);
  }, []);
  const s = useStudioChrome({ frame: 'none' }),
    runtime = useRef<StudioScene | null>(null),
    [inspectorRuntime, setInspectorRuntime] = useState<StudioScene | null>(null),
    [menu, setMenu] = useState(false),
    [titleSlot, setTitleSlot] = useState<HTMLDivElement | null>(null),
    [desktopLayout, setDesktopLayout] = useDesktopLayout(),
    [trail, setTrail] = useState(false),
    [poseMenu, setPoseMenu] = useState<{ x: number; y: number } | null>(null),
    [exporting, setExporting] = useState(false),
    [recording, setRecording] = useState(false),
    [characterExport, setCharacterExport] = useState(false),
    [saved, setSaved] = useState('Recovery copy'),
    recoveryReceipt = useRef<{
      project: typeof studio.state.project;
      workspace: typeof studio.state.workspace;
      drafts: typeof studio.state.drafts;
      revision: number;
      authoredRevision: number;
    } | null>(null),
    initialRecoverySeeded = useRef(false),
    [help, setHelp] = useState(false),
    fileInput = useRef<HTMLInputElement>(null),
    projectMenu = useRef<HTMLDivElement>(null),
    projectTrigger = useRef<HTMLButtonElement>(null);
  const poseMenuPresence = usePresence(poseMenu);
  useModalFocus({ rootRef: helpDialog, enabled: help, onEscape: () => setHelp(false) });
  const projectPopover = useTransientPopover({
    owner: 'project',
    open: menu,
    onClose: () => setMenu(false),
    rootRef: projectMenu,
    triggerRef: projectTrigger,
  });
  const openBoxSelection = () => {
    claimTransientPopover('box-selection');
    setTabletPanel(null);
    runtime.current?.beginBoxSelection();
  };
  useEffect(() => {
    const box = () => openBoxSelection();
    const properties = () => {
      try {
        localStorage.setItem('pose-properties-context', 'control');
      } catch {}
      // Touch navigation does not change the saved desktop dock.
      if (!isAndroid) setDesktopLayout({ properties: true });
      if (isAndroid && studio.state.selection.length) {
        claimTransientPopover('workspace-panel');
        if (compactViewport || timelineExpanded) setTimelineOpen(false);
        setTabletPanel('properties');
      }
    };
    window.addEventListener('pose-box-select', box);
    window.addEventListener('pose-open-properties', properties);
    return () => {
      window.removeEventListener('pose-box-select', box);
      window.removeEventListener('pose-open-properties', properties);
    };
  }, [compactViewport, timelineExpanded]);
  // A tablet with both editors open may rotate into a single-panel layout.
  useEffect(() => {
    if (isAndroid && compactViewport && timelineOpen && tabletPanel) setTabletPanel(null);
  }, [compactViewport, timelineOpen, tabletPanel]);
  useEffect(() => {
    const dismiss = (event: Event) => {
      if (event.defaultPrevented) return;
      if (menu) {
        event.preventDefault();
        setMenu(false);
      } else if (tabletPanel) {
        event.preventDefault();
        setTabletPanel(null);
      } else if (timelineOpen) {
        event.preventDefault();
        setTimelineOpen(false);
      }
    };
    window.addEventListener('pose-dismiss-overlay', dismiss);
    return () => window.removeEventListener('pose-dismiss-overlay', dismiss);
  }, [menu, tabletPanel, timelineOpen]);
  useEffect(() => {
    if (!isAndroid || !tabletPanel) return;
    const dismissPanel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setTabletPanel(null);
    };
    window.addEventListener('keydown', dismissPanel);
    return () => window.removeEventListener('keydown', dismissPanel);
  }, [tabletPanel]);
  useEffect(() => {
    if (!settingsOpen) return;
    const dismissSettings = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setSettingsOpen(false);
    };
    window.addEventListener('keydown', dismissSettings);
    return () => window.removeEventListener('keydown', dismissSettings);
  }, [settingsOpen]);
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (t.matches('.modal-backdrop') && !recording && !exporting) {
        setAssets(false);
        setImporting(false);
        setSettingsOpen(false);
        setHelp(false);
        setNewAction(null);
      }
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [recording, exporting]);
  const characterPreview = !!s.workspace?.previewCharacterId,
    retarget = s.retargetMode,
    setRetarget = (value: boolean) => {
      if (isAndroid && value) setTabletPanel('rig');
      if (
        value &&
        !studio.state.workspace?.previewCharacterId &&
        studio.state.workspace?.activeCharacterId
      )
        studio.selectPreviewCharacter(studio.state.workspace.activeCharacterId);
      studio.patch({
        retargetMode: value,
        retargetRest: value && !studio.state.playing,
        playerView: false,
      });
      runtime.current?.resetView();
    };
  useEffect(() => {
    if (isAndroid && !retarget && tabletPanel === 'properties' && !s.selection.length)
      setTabletPanel(null);
  }, [s.selection.length, tabletPanel, retarget]);
  useEffect(() => {
    if (isAndroid) return;
    let press: { x: number; y: number; cancels: boolean } | null = null;
    const inViewport = (t: EventTarget | null) =>
      !!(t as HTMLElement | null)?.closest?.('.area-viewport canvas');
    const down = (e: PointerEvent) => {
      if (e.button !== 2 || !inViewport(e.target)) return;
      const st = studio.state;
      press = { x: e.clientX, y: e.clientY, cancels: st.interacting || !!st.boxSelection };
    };
    const menu = (e: MouseEvent) => {
      if (!press || !inViewport(e.target)) return;
      const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4,
        open =
          !moved &&
          !press.cancels &&
          !studio.state.retargetMode &&
          studio.state.selection.length > 0;
      press = null;
      if (open) setPoseMenu({ x: e.clientX, y: e.clientY });
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('contextmenu', menu, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('contextmenu', menu, true);
    };
  }, []);
  const onRecoverySaved = useCallback(() => {
    const { project, workspace, drafts, revision } = studio.state;
    recoveryReceipt.current = {
      project,
      workspace,
      drafts,
      revision,
      authoredRevision: studio.authoredRevision,
    };
    setSaved('Recovery copy up to date');
  }, []);
  const setRuntime = useCallback((r: StudioScene | null) => {
    runtime.current = r;
    setInspectorRuntime(r);
    if (import.meta.env.DEV) {
      window.__studio = studio;
      window.__scene = r;
      if (new URLSearchParams(location.search).get('agent') === '1') {
        delete window.poseStudioAgent;
        if (r)
          void import('./agent/live').then(({ liveAgent }) => {
            if (runtime.current === r)
              window.poseStudioAgent = liveAgent(studio, () => r.analysisRig());
          });
      }
    }
  }, []);
  useEffect(() => {
    const flush = () => {
      const receipt = recoveryReceipt.current,
        state = studio.state;
      if (
        receipt &&
        receipt.project === state.project &&
        receipt.workspace === state.workspace &&
        receipt.drafts === state.drafts &&
        receipt.revision === state.revision &&
        receipt.authoredRevision === studio.authoredRevision
      )
        return;
      const data = studio.recoverySnapshot();
      if (data)
        try {
          void writeRecovery(data, undefined, {
            reuseSourceClips: receipt?.authoredRevision === studio.authoredRevision,
          }).catch(() => {});
        } catch {}
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  const file = useProjectFile(
      s.ready,
      exporting || recording || characterExport || importing || assets || !!rigOpen || !!newAction,
      async (shouldCancel) => runtime.current?.settled(30000, shouldCancel),
      onRecoverySaved,
    ),
    save = file.save;
  const importMode = useRef(false);
  const receive = (p: unknown, merge: boolean) => {
    if (merge) {
      try {
        studio.importAnimations(p);
      } finally {
        void discardProjectRecoveryRecords(p).catch(() => {});
      }
    } else file.requestOpen(p);
  };
  const open = async (merge = false) => {
    importMode.current = merge;
    if (window.studioDesktop) {
      if (!merge) studio.patch({ opening: { name: 'project', stage: 'Reading file' } });
      try {
        const p = await window.studioDesktop.openProject({ recovery: !merge });
        if (p) receive(p, merge);
        else if (!merge) studio.patch({ opening: null });
      } catch (e) {
        if (!merge) studio.patch({ opening: null });
        studio.patch({ message: (e as Error).message });
        reportFailure('Could not open project: ' + (e as Error).message);
      }
    } else fileInput.current?.click();
    setMenu(false);
  };
  const newClip = (demo: boolean) => {
    if (!runtime.current || !s.ready) return;
    if (demo) studio.addAnimation(runtime.current.restControls, true);
    else setNewAction('firstPerson');
    setMenu(false);
  };
  const chooseAction = (layer: RigLayer) => {
    const p = studio.state.project,
      w = studio.documentSnapshot();
    if (!p || !w || p.editing === layer) return;
    const target =
      w.clips.find((c) => c.id === p.bodyBase?.sourceId && c.project.editing === layer) ??
      w.clips.find(
        (c) => c.project.editing === layer && c.project.bodyBase?.sourceId === w.activeId,
      );
    if (target) studio.activate(target.id);
    else setNewAction(layer);
  };
  useEffect(() => {
    // Opening commits its validated snapshot explicitly. Let it finish before
    // a background autosave serializes the same large library again.
    if (!s.project || s.opening) return;
    // Workspace init has already validated and accepted a durable recovery
    // payload before installing this state. Seed the receipt once when the
    // exact accepted workspace is still current, so startup does not rewrite
    // the full library. A failed/fallback recovery has a different identity
    // and continues through the normal autosave path.
    if (!initialRecoverySeeded.current) {
      initialRecoverySeeded.current = true;
      const durable = readRecovery();
      if (durable && !getRecoveryState().writeHeld && studio.state.workspace === durable) {
        const { project, workspace, drafts, revision } = studio.state;
        recoveryReceipt.current = {
          project,
          workspace,
          drafts,
          revision,
          authoredRevision: studio.authoredRevision,
        };
        setSaved('Recovery copy up to date');
        return;
      }
    }
    const captured = {
      project: studio.state.project,
      workspace: studio.state.workspace,
      drafts: studio.state.drafts,
      revision: studio.state.revision,
      authoredRevision: studio.authoredRevision,
    };
    const receipt = recoveryReceipt.current;
    if (
      receipt &&
      receipt.project === captured.project &&
      receipt.workspace === captured.workspace &&
      receipt.drafts === captured.drafts &&
      receipt.revision === captured.revision &&
      receipt.authoredRevision === captured.authoredRevision
    ) {
      setSaved('Recovery copy up to date');
      return;
    }
    setSaved('Saving…');
    const t = setTimeout(() => {
      void (async () => {
        try {
          const data = studio.recoverySnapshot();
          if (data)
            await writeRecovery(data, undefined, {
              reuseSourceClips:
                recoveryReceipt.current?.authoredRevision === studio.authoredRevision,
            });
          const current = studio.state;
          if (
            current.project === captured.project &&
            current.workspace === captured.workspace &&
            current.drafts === captured.drafts &&
            current.revision === captured.revision &&
            studio.authoredRevision === captured.authoredRevision
          ) {
            recoveryReceipt.current = {
              project: captured.project,
              workspace: captured.workspace,
              drafts: captured.drafts,
              revision: captured.revision,
              authoredRevision: captured.authoredRevision,
            };
            setSaved('Recovery copy up to date');
          }
        } catch (error) {
          if (getRecoveryState().writeHeld) {
            setSaved('Recovery needs attention');
            return;
          }
          setSaved('Save needed · autosave full');
          reportFailure('Could not save local recovery: ' + (error as Error).message);
        }
      })();
    }, 650);
    return () => clearTimeout(t);
  }, [s.project, s.workspace, s.drafts, s.revision, s.opening, studio.authoredRevision]);
  const updateBlocked = useRef(false);
  updateBlocked.current =
    exporting ||
    recording ||
    characterExport ||
    importing ||
    assets ||
    !!rigOpen ||
    rigDirty ||
    !!newAction ||
    !!file.pending ||
    file.busy ||
    settingsOpen ||
    help ||
    menu;
  useEffect(() => {
    if (!isPwaBuild) return;
    void initializePwa();
    return configurePwaUpdate({
      canReload: () => ({
        allowed:
          studio.state.ready &&
          !studio.state.interacting &&
          !studio.state.playing &&
          !updateBlocked.current &&
          !getRecoveryState().writeHeld &&
          !studio.state.opening &&
          !isTypingTarget(document.activeElement),
        reason: 'The update will apply when the current edit, playback or file operation finishes.',
      }),
      persistSnapshot: async () => {
        const snapshot = studio.recoverySnapshot();
        if (!snapshot) return false;
        await writeRecovery(snapshot);
      },
      reload: () => {
        window.dispatchEvent(new Event('pose-before-update-reload'));
        window.location.reload();
      },
      onError: reportFailure,
    });
  }, []);
  useEffect(() => {
    if (isPwaBuild) notifyPwaIdle();
  }, [
    s.ready,
    s.interacting,
    s.playing,
    s.opening,
    file.pending,
    file.busy,
    exporting,
    importing,
    recording,
    characterExport,
    assets,
    rigOpen,
    newAction,
    settingsOpen,
    help,
    menu,
  ]);
  useEffect(() => {
    if (!isPwaBuild) return;
    const retry = () => {
      queueMicrotask(() => {
        void notifyPwaIdle();
      });
    };
    const unsubscribe = subscribeRecoveryState(retry);
    document.addEventListener('focusout', retry);
    return () => {
      unsubscribe();
      document.removeEventListener('focusout', retry);
    };
  }, []);
  useEditorShortcuts({
    runtime,
    pointer,
    retarget,
    pending: !!file.pending,
    recording,
    exporting,
    characterExport,
    help,
    newAction: !!newAction,
    importing,
    assets: assets || !!rigOpen,
    settingsOpen,
    openCommands: () => {
      setMenu(true);
      requestAnimationFrame(() => projectMenu.current?.querySelector('input')?.focus());
    },
    openBoxSelection,
    save,
    newActionDialog: () => setNewAction('firstPerson'),
  });
  useEffect(() => {
    if (!inspectorRuntime) return;
    inspectorRuntime.suspended = !!rigOpen;
    return () => {
      inspectorRuntime.suspended = false;
    };
  }, [inspectorRuntime, rigOpen]);
  const openRig = () => {
    studio.patch({ playing: false });
    setTabletPanel(null);
    setAssets(false);
    setMenu(false);
    setRetarget(false);
    setTimelineOpen(false);
    setTimelineExpanded(false);
    setRigSetup(false);
    setRigOpen(true);
  };
  const controls = retarget ? (
    <CharacterPanel openRig={openRig} runtime={runtime.current} />
  ) : (
    <ControlList />
  );
  const inspector = retarget ? (
    <RetargetInspector runtime={runtime.current} />
  ) : (
    <Inspector
      openRig={openRig}
      onClose={() => {
        if (isAndroid) setTabletPanel(null);
        else setDesktopLayout({ properties: false });
      }}
      runtime={inspectorRuntime}
      attach={(target, position, rotation) =>
        runtime.current?.setAttachment(target, position, rotation)
      }
      pick={() => runtime.current?.pickAttachment()}
      switchLimb={(limb, mode) => runtime.current?.switchLimb(limb, mode)}
    />
  );
  const newProject = () => {
    const data = library(blankProject(runtime.current?.restControls ?? {}));
    data.name = 'Untitled project';
    file.requestOpen(data);
  };
  const openExample = async () => {
    try {
      const data = await window.studioDesktop?.openExample();
      if (data) file.requestOpen(data);
    } catch (e) {
      studio.patch({ message: (e as Error).message });
    }
  };
  const closePoseMenu = useCallback(() => setPoseMenu(null), []);
  const {
    menus: studioMenus,
    poseItems,
    viewItems,
    frameSelection,
    resetCamera,
  } = editorMenus({
    s,
    processing: recording || exporting,
    characterPreview,
    retarget,
    runtime,
    trail,
    setTrail,
    desktopLayout,
    setDesktopLayout,
    newProject,
    newClip: () => newClip(false),
    open,
    save,
    openExample,
    receive: (value) => receive(value, false),
    openBoxSelection,
    show: (panel) => {
      setMenu(false);
      const dialogs = {
        Rig: openRig,
        Importing: setImporting,
        Assets: setAssets,
        CharacterExport: setCharacterExport,
        Exporting: setExporting,
        Recording: setRecording,
        InstallOpen: setInstallOpen,
        Help: setHelp,
      };
      dialogs[panel](true);
    },
  });
  const originalModel =
    s.workspace?.characters?.find((c) => c.id === s.workspace?.previewCharacterId)?.name ?? 'Manny';
  const useOriginal = () => {
    setRigOpen(false);
    setRigSetup(false);
    setMenu(false);
  };
  const menus: Menu[] = rigOpen
    ? [
        {
          label: 'File',
          items: [
            {
              icon: FolderOpen,
              label: 'Open mesh or rig project',
              run: () => rigActions.current?.pick(),
            },
            {
              icon: Save,
              label: 'Save rig project',
              shortcut: 'Ctrl S',
              run: () => rigActions.current?.save(),
            },
            {
              icon: Upload,
              label: rigSetup ? 'Export rigged GLB' : 'Export animated GLB',
              run: () => rigActions.current?.exportFile(),
            },
            'separator',
            { icon: PersonStanding, label: 'Return to ' + originalModel, run: useOriginal },
          ],
        },
        {
          label: 'Edit',
          items: [
            { label: 'Undo', shortcut: 'Ctrl Z', run: () => rigActions.current?.undo() },
            { label: 'Redo', shortcut: 'Ctrl Y', run: () => rigActions.current?.redo() },
          ],
        },
        { label: 'Help', items: [] },
      ]
    : studioMenus;
  return (
    <div
      data-custom-rig={rigOpen || undefined}
      onKeyDownCapture={(event) => {
        // Let Escape dismiss the native picker before the surrounding panel.
        if (
          event.key === 'Escape' &&
          CSS.supports('selector(select:open)') &&
          document.querySelector('select:open')
        )
          event.stopPropagation();
      }}
      className={
        'app ' +
        (!isAndroid ? 'desktop-workspace ' : '') +
        (s.tab === 'curves' ? 'curves-open' : '') +
        (timelineExpanded && (!isAndroid || timelinePresence.value) ? ' timeline-expanded' : '') +
        (timelinePresence.value ? ' timeline-open' : '') +
        (timelineOpen ? ' timeline-visible' : '') +
        (shownPanel ? ' sheet-open' : '')
      }
      style={panels.style}
    >
      <header className="titlebar">
        <div className="title-menu" ref={projectMenu}>
          <button
            ref={projectTrigger}
            className="brand"
            aria-label="Application menu"
            title={isAndroid ? 'Application menu' : 'Application menu · Find a command (/)'}
            aria-keyshortcuts={isAndroid ? undefined : '/'}
            disabled={recording || exporting}
            aria-expanded={menu}
            onClick={() => {
              if (!menu) projectPopover.announce();
              setMenu(!menu);
            }}
          >
            <Waypoints size={18} />
            {isAndroid && <span className="touch-wordmark">Pose Studio</span>}
            {!isAndroid && (
              <span className="brand-name">
                Pose Studio
                <ChevronDown size={13} />
              </span>
            )}
          </button>
          <MotionPresence show={menu}>
            {!isAndroid ? (
              <div className="desktop-command-menu" data-editor-overlay>
                <MenuBar
                  menus={menus}
                  disabled={recording || exporting}
                  onCommand={() => setMenu(false)}
                />
              </div>
            ) : (
              <TouchCommandMenu
                menus={menus}
                close={() => setMenu(false)}
                updates={nativeAndroid}
                project={
                  rigOpen ? null : (
                    <label className="project-menu-field">
                      <input
                        aria-label="Library project name"
                        disabled={!s.ready}
                        maxLength={100}
                        value={s.workspace?.name ?? ''}
                        onChange={(e) => studio.renameWorkspace(e.target.value)}
                      />
                    </label>
                  )
                }
                recent={
                  rigOpen ? null : (
                    <RecentProjects
                      open={(p) => {
                        receive(p, false);
                        setMenu(false);
                      }}
                    />
                  )
                }
              />
            )}
          </MotionPresence>
        </div>
        {(!isAndroid || rigOpen) && (
          <nav className="workspace-switch" aria-label="Workspace">
            <button
              className="desktop-header-trigger"
              title="Animate workspace"
              aria-label="Animate"
              aria-pressed={rigOpen ? !rigSetup : !retarget}
              disabled={recording || exporting}
              onClick={() => (rigOpen ? setRigSetup(false) : setRetarget(false))}
            >
              <Clapperboard size={15} />
              <span>Animate</span>
            </button>
            <button
              className="desktop-header-trigger"
              title="Character setup workspace"
              aria-label="Character setup"
              aria-pressed={rigOpen ? rigSetup : retarget}
              disabled={recording || exporting}
              onClick={() => (rigOpen ? setRigSetup(true) : setRetarget(true))}
            >
              <PersonStanding size={15} />
              <span>Character setup</span>
            </button>
          </nav>
        )}
        {!rigOpen && (
          <>
            <span className="project-title" title={s.workspace?.name}>
              {s.workspace?.name}
            </span>
            <PwaUpdateIndicator
              onOpen={() => {
                claimTransientPopover('app-update');
                setInstallOpen(true);
              }}
              fallback={
                <span
                  className={'save-indicator ' + (saved === 'Saving…' ? 'saving' : '')}
                  title={saved}
                  aria-label={saved}
                >
                  {saved === 'Saving…' ? <LoaderCircle size={14} /> : <Check size={14} />}
                </span>
              }
            />
          </>
        )}
        <div className="title-spacer" ref={setTitleSlot} />
        {nativeAndroid && (
          <Updates
            file={file}
            blocked={
              recording ||
              exporting ||
              characterExport ||
              importing ||
              assets ||
              !!rigOpen ||
              !!newAction ||
              file.pending
            }
          />
        )}
        {isAndroid && !rigOpen && (
          <>
            <button
              className="export-button"
              aria-label="Export recording"
              title="Export recording"
              disabled={!s.ready || recording || exporting}
              onClick={() => {
                setMenu(false);
                setRecording(true);
              }}
            >
              <Video size={18} />
            </button>
            <button
              className="export-button"
              aria-label={isAndroid ? 'Export' : 'Export to Unreal'}
              title={isAndroid ? 'Export' : 'Export to Unreal'}
              disabled={!s.ready || recording || exporting}
              onClick={() => {
                setMenu(false);
                if (characterPreview) setCharacterExport(true);
                else setExporting(true);
              }}
            >
              <Upload size={18} />
            </button>
          </>
        )}
        <WindowControls />
      </header>
      {installPresence.value && (
        <InstallStudio exiting={installPresence.exiting} close={() => setInstallOpen(false)} />
      )}
      {!isAndroid ? (
        <DesktopWorkspace
          suspended={!!rigOpen}
          scene={<Viewport onRuntime={setRuntime} />}
          controls={controls}
          inspector={inspector}
          controllerTools={
            <PoseActions
              presentation="rail"
              mirror={() => runtime.current?.mirrorSelectedPose()}
              pasteMirrored={() => runtime.current?.pasteMirroredPose()}
            />
          }
          animations={(closeLibrary, visible) => (
            <AnimationBar
              visible={visible}
              onClose={closeLibrary}
              embedded
              create={() => newClip(false)}
              importClips={() => setImporting(true)}
            />
          )}
          sizes={panels.sizes}
          resize={panels.change}
          retarget={retarget}
          toolbarSlot={rigOpen ? null : titleSlot}
          preview={<PreviewModel openRig={openRig} runtime={runtime.current} />}
          viewItems={viewItems}
          frameSelection={frameSelection}
          resetCamera={resetCamera}
          layout={{
            ...desktopLayout,
          }}
          openSettings={() => setSettingsOpen(true)}
          toggleProperties={() => {
            setDesktopLayout({ properties: !desktopLayout.properties });
          }}
          toggleEditors={() => setDesktopLayout({ editors: !desktopLayout.editors })}
        />
      ) : (
        <>
          <div className="workspace" inert={!!rigOpen} hidden={!!rigOpen}>
            <Viewport onRuntime={setRuntime} />
          </div>
          <div className="desktop-pose-context controller-overlay-layer">
            <PoseActions
              mirror={() => runtime.current?.mirrorSelectedPose()}
              pasteMirrored={() => runtime.current?.pasteMirroredPose()}
            />
          </div>
        </>
      )}
      {isAndroid && !rigOpen && (
        <>
          <TabletWorkspace
            boxSelect={openBoxSelection}
            panel={tabletPanel}
            pose={() => {
              claimTransientPopover('workspace-panel');
              setTabletPanel(null);
              setTimelineOpen(false);
              setTimelineExpanded(false);
            }}
            toggle={(p) => {
              claimTransientPopover('workspace-panel');
              if (p === 'tools') {
                setTabletPanel(null);
                setSettingsOpen(true);
                return;
              }
              if (p === 'properties' && !retarget && !s.selection.length) p = 'rig';
              if (compactViewport || timelineExpanded) setTimelineOpen(false);
              setTabletPanel((current) => (current === p ? null : p));
            }}
            timeline={timelineOpen}
            toggleTimeline={() => {
              claimTransientPopover('timeline');
              if (compactViewport) setTabletPanel(null);
              setTimelineOpen((v) => !v);
            }}
          />
          {shownPanel && (
            <TabletDrawer
              panel={shownPanel}
              hideHeader={shownPanel === 'animations' || (shownPanel === 'properties' && !retarget)}
              exiting={panelPresence.exiting}
              close={() => {
                setTabletPanel(null);
              }}
            >
              {shownPanel === 'rig' ? (
                controls
              ) : shownPanel === 'properties' ? (
                inspector
              ) : shownPanel === 'animations' ? (
                <AnimationBar
                  onClose={() => setTabletPanel(null)}
                  embedded
                  create={() => newClip(false)}
                  importClips={() => setImporting(true)}
                />
              ) : (
                <TabletSettings
                  retarget={retarget}
                  setRetarget={setRetarget}
                  chooseAction={chooseAction}
                  openAssets={() => setAssets(true)}
                  runtime={runtime.current}
                  save={save}
                  help={() => setHelp(true)}
                />
              )}
            </TabletDrawer>
          )}
        </>
      )}
      {isAndroid && !rigOpen && timelinePresence.value && (
        <Timeline
          exiting={isAndroid && timelinePresence.exiting}
          expanded={timelineExpanded}
          expand={() => setTimelineExpanded((v) => !v)}
          close={isAndroid ? () => setTimelineOpen(false) : undefined}
        />
      )}
      <KeyframeMenu />
      {poseMenuPresence.value && (
        <ContextMenu
          x={poseMenuPresence.value.x}
          y={poseMenuPresence.value.y}
          label="Pose"
          items={poseItems}
          close={closePoseMenu}
          exiting={poseMenuPresence.exiting}
        />
      )}

      <FailureNotice />
      <RecoveryNotice />
      <UpdateProgress />
      <footer
        className="statusbar"
        hidden={s.message === 'Ready · open a project or import assets'}
      >
        <span role="status">{s.message}</span>
        <span>
          {s.retargetMode
            ? 'Retarget · ' +
              (s.workspace?.characters?.find((c) => c.id === s.workspace?.activeCharacterId)
                ?.name ?? 'No character')
            : Object.keys(s.drafts).length
              ? 'Unkeyed pose'
              : s.ready
                ? (s.workspace?.characters?.find((c) => c.id === s.workspace?.previewCharacterId)
                    ?.name ?? 'Manny') + ' · shared Manny rig'
                : 'Loading'}
          <i />v{__APP_VERSION__}
        </span>
      </footer>
      <input
        ref={fileInput}
        type="file"
        accept=".pose,.json,.manny"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f)
            try {
              if (!importMode.current)
                studio.patch({
                  opening: {
                    name: f.name.replace(/\.(pose|json|manny)$/i, ''),
                    stage: 'Reading file',
                  },
                });
              receive(
                await decodeProject(new Uint8Array(await f.arrayBuffer())),
                importMode.current,
              );
            } catch (err) {
              studio.patch({ opening: null, message: (err as Error).message });
              reportFailure('Could not open project: ' + (err as Error).message);
            }
          e.target.value = '';
        }}
      />
      <ProjectLoading />
      {rigOpen !== null && (
        <Suspense
          fallback={
            <div className="modal-backdrop" role="status">
              Loading mesh tools...
            </div>
          }
        >
          <RigWorkspace
            open={rigOpen}
            close={useOriginal}
            setup={rigSetup}
            setSetup={setRigSetup}
            originalModel={originalModel}
            controls={rigActions}
            toolbar={titleSlot}
            onDirty={setRigDirty}
          />
        </Suspense>
      )}
      <ToolOverlay show={assets}>
        <AssetLibrary
          openRig={openRig}
          runtime={runtime.current}
          close={() => setAssets(false)}
          characterSetup={() => setRetarget(true)}
          animationImport={() => setImporting(true)}
        />
      </ToolOverlay>
      <ToolOverlay show={importing}>
        <AnimationImport
          runtime={runtime.current}
          close={() => setImporting(false)}
          nativeImport={() => void open(true)}
        />
      </ToolOverlay>
      <MotionOverlay show={settingsOpen}>
        <div className="modal-backdrop">
          <section
            ref={settingsDialog}
            className="modal standalone-settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Studio settings"
          >
            <header>
              <h2>Studio settings</h2>
              <button aria-label="Close settings" onClick={() => setSettingsOpen(false)}>
                <X size={18} />
              </button>
            </header>
            <TabletSettings
              retarget={retarget}
              setRetarget={setRetarget}
              chooseAction={chooseAction}
              openAssets={() => {
                setSettingsOpen(false);
                setAssets(true);
              }}
              runtime={runtime.current}
              save={save}
              help={() => {
                setSettingsOpen(false);
                setHelp(true);
              }}
            />
          </section>
        </div>
      </MotionOverlay>
      <MotionOverlay show={file.pending}>{file.dialog}</MotionOverlay>
      <MotionOverlay show={!!newAction}>
        <NewActionDialog
          initial={newAction ?? 'firstPerson'}
          rest={runtime.current?.restControls ?? {}}
          close={() => setNewAction(null)}
        />
      </MotionOverlay>
      <ToolOverlay show={recording}>
        <RecordingDialog runtime={runtime.current} close={() => setRecording(false)} />
      </ToolOverlay>
      <MotionOverlay show={characterExport}>
        <RetargetExport runtime={runtime.current} close={() => setCharacterExport(false)} />
      </MotionOverlay>
      <ToolOverlay show={exporting}>
        {portablePlatform ? (
          <AndroidExportDialog
            runtime={runtime.current}
            save={save}
            close={() => setExporting(false)}
          />
        ) : (
          <ExportDialog runtime={runtime.current} close={() => setExporting(false)} />
        )}
      </ToolOverlay>
      <MotionPresence show={help} kind="overlay">
        <div className="modal-backdrop">
          <section ref={helpDialog} className="modal compact-modal" role="dialog" aria-modal="true">
            <header>
              <h2>Make your first animation</h2>
              <button aria-label="Close help" onClick={() => setHelp(false)}>
                <X size={18} />
              </button>
            </header>
            <p>
              {isAndroid && (
                <>
                  Touch or S Pen: drag a control to pose it, or use its axis handles. Drag empty
                  space to orbit; use two fingers to pan and pinch. A second finger cancels a
                  tentative pose before navigating. Rig, Pose, Clips and Tools open drawers;
                  Timeline opens timing controls.{' '}
                </>
              )}
              Use + above the viewport to add animations. Switch tabs to keep working without
              closing anything. Pick a control, choose a frame, and pose it. With Auto key enabled,
              each edit becomes a keyframe. Drag the diamonds to change timing.
            </p>
            <dl className="shortcuts">
              {SHORTCUTS.map(([key, label]) => (
                <div key={key}>
                  <dt>
                    <kbd>{key}</kbd>
                  </dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
            <p className="help-text">
              Change “Following” to attach a hand or prop. Switching attachments preserves its
              current position. With Auto key off, press K before changing frames to keep your pose.
            </p>
          </section>
        </div>
      </MotionPresence>
    </div>
  );
}

import { Waypoints, Box, FilePlus, FolderOpen, Save, Upload, Video } from 'lucide-react';
import { studio } from '../core/store';
import { isTouch as isAndroid, portablePlatform } from '../platform/storage';
import { isPwaBuild } from '../platform/pwa';
import type { StudioScene } from '../scene/StudioScene';
import { RecentProjects } from './RecentProjects';
import type { DesktopLayout } from './DesktopWorkspace';
import type { Menu, MenuItem } from './MenuBar';
import { interpolationChoicesFor } from './interpolationOptions';

type EditorDialog =
  | 'Rig'
  | 'Importing'
  | 'Assets'
  | 'CharacterExport'
  | 'Exporting'
  | 'Recording'
  | 'InstallOpen'
  | 'Help';
interface MenuContext {
  s: typeof studio.state;
  processing: boolean;
  characterPreview: boolean;
  retarget: boolean;
  runtime: { current: StudioScene | null };
  trail: boolean;
  setTrail: (value: boolean) => void;
  desktopLayout: DesktopLayout;
  setDesktopLayout: (patch: Partial<DesktopLayout>) => void;
  show: (panel: EditorDialog) => void;
  newProject: () => void;
  newClip: () => void;
  open: () => void;
  save: () => void;
  openExample: () => void;
  receive: (value: unknown) => void;
  openBoxSelection: () => void;
}

// One catalog supplies the project menu, command search, viewport and pose context menu.
export function editorMenus({
  s,
  processing,
  characterPreview,
  retarget,
  runtime,
  trail,
  setTrail,
  desktopLayout,
  setDesktopLayout,
  show,
  newProject,
  newClip,
  open,
  save,
  openExample,
  receive,
  openBoxSelection,
}: MenuContext) {
  const busy = !s.ready || processing,
    selected = s.selection.length > 0,
    keyLocked = selected && !!s.project && s.selection.every((id) => s.project!.tracks[id].keyLock);
  const activeInterpolation = s.project?.tracks[s.selected]?.interpolation,
    interpolationChoices = interpolationChoicesFor(
      activeInterpolation === undefined || activeInterpolation === 'smooth'
        ? 'bezier'
        : activeInterpolation,
    );

  // Scene presentation lives in the viewport's own View menu, as in Blender.
  const frameSelection = () => runtime.current?.frameSelected();
  const resetCamera = () => runtime.current?.resetView();
  const viewItems: MenuItem[] = [
    { label: 'Frame selected', shortcut: 'F', run: frameSelection },
    { label: 'Reset view', shortcut: 'Home', run: resetCamera },
    {
      label: 'Player camera',
      shortcut: 'Numpad 0',
      checked: s.playerView,
      disabled: retarget,
      run: () => studio.patch({ playerView: !s.playerView }),
    },
    {
      label: 'Game view',
      shortcut: 'Shift G',
      checked: s.gameView,
      run: () => runtime.current?.toggleGameView(),
    },
    {
      label: 'Cinematic lighting',
      checked: s.cinematic,
      run: () => studio.setCinematic(!s.cinematic),
    },
    {
      label: 'Camera preview',
      checked: s.cameraPreview,
      run: () => studio.patch({ cameraPreview: !s.cameraPreview }),
    },
    {
      label: 'Motion trail',
      checked: trail,
      disabled: retarget,
      run: () => {
        runtime.current?.toggleTrail();
        setTrail(!trail);
      },
    },
  ];
  const menus: Menu[] = [
    {
      label: 'File',
      items: [
        { icon: FilePlus, label: 'New project', run: newProject, disabled: !s.ready },
        {
          icon: FilePlus,
          label: 'New animation…',
          shortcut: 'Ctrl N',
          run: () => newClip(),
          disabled: !s.ready,
        },
        { icon: FolderOpen, label: 'Open project…', run: () => void open(), disabled: !s.ready },
        { icon: Save, label: 'Save project', shortcut: 'Ctrl S', run: save, disabled: !s.ready },
        'separator',
        {
          icon: Waypoints,
          label: 'Animate custom mesh',
          run: () => show('Rig'),
          disabled: !s.ready,
        },
        {
          icon: FolderOpen,
          label: 'Import animation…',
          run: () => {
            show('Importing');
          },
          disabled: !s.ready,
        },
        {
          icon: Box,
          label: isAndroid ? 'Project assets…' : 'Models, props and animations…',
          run: () => {
            show('Assets');
          },
          disabled: !s.ready,
        },
        'separator',
        {
          // The browser build saves .pose (Unreal packaging needs the desktop app).
          icon: Upload,
          label: isAndroid
            ? 'Export animation…'
            : characterPreview
              ? 'Export character animation…'
              : portablePlatform
                ? 'Export…'
                : 'Export to Unreal…',
          run: () => {
            show(!isAndroid && characterPreview ? 'CharacterExport' : 'Exporting');
          },
          disabled: busy,
        },
        {
          icon: Video,
          label: 'Record video…',
          run: () => {
            show('Recording');
          },
          disabled: busy,
        },
        'separator',
        isPwaBuild
          ? {
              label: 'Install app and offline status…',
              run: () => {
                show('InstallOpen');
              },
            }
          : { label: 'Open Axe studio example…', run: () => void openExample() },
      ],
      footer: (
        <>
          <label className="menu-field">
            Project name
            <input
              aria-label="Project name"
              disabled={!s.ready}
              maxLength={100}
              value={s.workspace?.name ?? ''}
              onChange={(e) => studio.renameWorkspace(e.target.value)}
            />
          </label>
          <RecentProjects open={(p) => receive(p)} />
        </>
      ),
    },
    {
      label: 'Edit',
      items: [
        { label: 'Select controls', shortcut: 'Q', run: () => studio.patch({ mode: 'select' }) },
        { label: 'Undo', shortcut: 'Ctrl Z', run: () => studio.undo() },
        { label: 'Redo', shortcut: 'Ctrl Y', run: () => studio.redo() },
        'separator',
        { label: 'Select all controls', shortcut: 'A', run: () => studio.selectAll() },
        { label: 'Deselect all', shortcut: 'Alt A', run: () => studio.deselectAll() },
        { label: 'Invert selection', shortcut: 'Ctrl I', run: () => studio.invertSelection() },
        {
          label: 'Box select',
          shortcut: 'B',
          run: openBoxSelection,
          disabled: retarget,
        },
        'separator',
        {
          label: 'Hide selected',
          shortcut: 'H',
          run: () => studio.hideSelected(false),
          disabled: !selected,
        },
        {
          label: 'Hide others',
          shortcut: 'Shift H',
          run: () => studio.hideSelected(true),
          disabled: !selected,
        },
        { label: 'Show all controls', shortcut: 'Alt H', run: () => studio.showControls(true) },
      ],
    },
    {
      label: 'Pose',
      items: [
        {
          label: 'Copy pose',
          shortcut: 'Ctrl C',
          run: () => studio.copySelectedPose(),
          disabled: !selected,
        },
        {
          label: 'Copy whole-rig pose',
          shortcut: 'Ctrl Shift C',
          run: () => studio.copyPose('rig'),
        },
        {
          label: 'Paste pose',
          shortcut: 'Ctrl V',
          run: () => studio.pastePose(),
          disabled: !s.clipboard,
        },
        {
          label: 'Paste mirrored',
          shortcut: 'Ctrl Shift V',
          run: () => runtime.current?.pasteMirroredPose(),
          disabled: !s.clipboard,
        },
        {
          label: 'Mirror to other side',
          run: () => runtime.current?.mirrorSelectedPose(),
          disabled: !selected,
        },
        'separator',
        {
          label: 'Reset location',
          shortcut: 'Alt G',
          run: () => studio.resetSelected('location'),
          disabled: !selected,
        },
        {
          label: 'Reset rotation',
          shortcut: 'Alt R',
          run: () => studio.resetSelected('rotation'),
          disabled: !selected,
        },
        {
          label: 'Ground and key',
          run: () => window.dispatchEvent(new Event('pose-ground-selection')),
          disabled: !selected,
        },
      ],
    },
    {
      label: 'Key',
      items: [
        {
          label: 'Insert keyframe…',
          shortcut: 'I',
          run: () => studio.showKeyframeMenu(innerWidth * 0.5, innerHeight * 0.35),
          disabled: !selected,
        },
        {
          label: 'Delete key at frame',
          shortcut: 'Delete',
          run: () => studio.removeKey(),
          disabled: !selected,
        },
        'separator',
        { label: 'Auto key', checked: s.autoKey, run: () => studio.patch({ autoKey: !s.autoKey }) },
        {
          label: 'Lock new keys on selection',
          checked: keyLocked,
          disabled: !selected,
          run: () => studio.setControlKeyLock(s.selection, !keyLocked),
        },
        'separator',
        ...interpolationChoices.map(({ value, label }) => ({
          label: 'Interpolation: ' + label,
          run: () => studio.setInterpolation(value === 'bezier' ? 'smooth' : value),
          disabled: !s.project,
        })),
      ],
    },
    { label: 'View', items: viewItems },
    {
      label: 'Window',
      items: [
        {
          label: 'Dope sheet and graph editor',
          checked: desktopLayout.editors,
          disabled: retarget,
          run: () => setDesktopLayout({ editors: !desktopLayout.editors }),
        },
        {
          label: 'Properties',
          shortcut: 'T',
          checked: desktopLayout.properties,
          disabled: retarget,
          run: () => setDesktopLayout({ properties: !desktopLayout.properties }),
        },
      ],
    },
    {
      label: 'Help',
      items: [
        {
          label: 'Keyboard shortcuts',
          run: () => {
            show('Help');
          },
        },
      ],
    },
  ];

  const group = (name: string) => menus.find((menu) => menu.label === name)?.items ?? [];
  const poseItems: MenuItem[] = [...group('Pose'), 'separator', ...group('Key').slice(0, 2)];
  return { menus, poseItems, viewItems, frameSelection, resetCamera };
}

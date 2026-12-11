import { useLayoutEffect, useRef } from 'react';
import { isTouch as isAndroid } from '../platform/storage';
import { appInstallSnapshot } from '../platform/pwa';
import { studio } from '../core/store';
import { isTypingTarget, isInteractiveShortcutTarget } from '../core/shortcuts';
import type { StudioScene } from '../scene/StudioScene';

interface ShortcutContext {
  runtime: { current: StudioScene | null };
  pointer: { current: { x: number; y: number } };
  retarget: boolean;
  pending: boolean;
  recording: boolean;
  exporting: boolean;
  characterExport: boolean;
  help: boolean;
  newAction: boolean;
  importing: boolean;
  assets: boolean;
  settingsOpen: boolean;
  openCommands: () => void;
  openBoxSelection: () => void;
  save: () => void;
  newActionDialog: () => void;
}

// Subscribe once. Commands always read the most recently committed editor context.
export function useEditorShortcuts(context: ShortcutContext) {
  const current = useRef(context);
  useLayoutEffect(() => {
    current.current = context;
  });
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => dispatchShortcut(event, current.current);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function dispatchShortcut(
  e: KeyboardEvent,
  {
    runtime,
    pointer,
    retarget,
    pending,
    recording,
    exporting,
    characterExport,
    help,
    newAction,
    importing,
    assets,
    settingsOpen,
    openCommands,
    openBoxSelection,
    save,
    newActionDialog,
  }: ShortcutContext,
) {
  if (appInstallSnapshot().updateApplying) return;
  const resetKey = e.key.toLowerCase();
  if (
    e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    (resetKey === 'g' || resetKey === 'r') &&
    !studio.state.keyframeMenu &&
    !exporting &&
    !recording &&
    !characterExport &&
    !retarget &&
    !help &&
    !newAction &&
    !pending &&
    !importing &&
    !assets
  ) {
    const target = e.target as HTMLElement;
    if (
      !target.closest('[role=dialog],[data-editor-overlay],.curve-editor,.timeline') &&
      (!isTypingTarget(target) || target.matches('input[type=number]'))
    ) {
      e.preventDefault();
      if (target.matches('input[type=number]')) target.blur();
      runtime.current?.handleTransformKey(new KeyboardEvent('keydown', { key: 'Escape' }));
      studio.resetSelected(resetKey === 'g' ? 'location' : 'rotation');
      return;
    }
  }
  if (
    studio.state.keyframeMenu ||
    e.defaultPrevented ||
    isTypingTarget(e.target) ||
    exporting ||
    recording ||
    characterExport ||
    help ||
    newAction ||
    pending ||
    importing ||
    assets ||
    settingsOpen ||
    (!e.ctrlKey && !e.metaKey && isInteractiveShortcutTarget(e.target)) ||
    !!document.querySelector('dialog[open]') ||
    (e.target as HTMLElement).closest('[role=dialog],[data-editor-overlay]')
  )
    return;
  if (!isAndroid && e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    openCommands();
    return;
  }
  if (retarget) {
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 's') {
      e.preventDefault();
      save();
    } else if (k === ' ') {
      e.preventDefault();
      studio.patch({ playing: !studio.state.playing, retargetRest: false });
    } else if (k === 'arrowleft' || k === 'arrowright') {
      e.preventDefault();
      studio.setFrame(studio.state.frame + (k === 'arrowleft' ? -1 : 1));
    } else if (k === 'home' || k === 'end') {
      e.preventDefault();
      studio.setFrame(k === 'home' ? 0 : (studio.state.project?.end ?? 0));
    }
    return;
  }
  if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'g') {
    e.preventDefault();
    runtime.current?.toggleGameView();
    return;
  }
  if (runtime.current?.handleTransformKey(e)) return;
  if (e.code === 'Numpad0') {
    e.preventDefault();
    studio.patch({
      playerView: !studio.state.playerView,
      message: studio.state.playerView ? 'Orbit view' : 'Player camera · Numpad 0 to return',
    });
    return;
  }
  // Like Blender, timeline shortcuts follow the editor under the pointer,
  // including after switching actions using the tabs above the viewport.
  const target = e.target as HTMLElement,
    hovered = document
      .elementFromPoint(pointer.current.x, pointer.current.y)
      ?.closest('.dope-sheet');
  if (hovered && !target.closest('.dope-sheet,.curve-editor')) {
    const forwarded = new KeyboardEvent('keydown', {
      key: e.key,
      code: e.code,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      bubbles: true,
      cancelable: true,
    });
    if (!hovered.dispatchEvent(forwarded)) {
      e.preventDefault();
      return;
    }
  }
  const k = e.key.toLowerCase(),
    graph = !!(e.target as HTMLElement).closest('.curve-editor');
  if (!graph) {
    if (e.altKey && k === 'r') {
      e.preventDefault();
      studio.resetSelected('rotation');
      return;
    }
    if (e.altKey && k === 'g') {
      e.preventDefault();
      studio.resetSelected('location');
      return;
    }
    if (e.altKey && k === 'h') {
      e.preventDefault();
      studio.showControls(true);
      return;
    }
    if (k === 'a' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.altKey ? studio.deselectAll() : studio.selectAll();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && k === 'i') {
      e.preventDefault();
      studio.invertSelection();
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      if (k === ',' || k === '.') {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent('transform-options', { detail: k === ',' ? 'orientation' : 'pivot' }),
        );
        return;
      }
      if (k === 'b') {
        e.preventDefault();
        openBoxSelection();
        return;
      }
      if (k === 't' && !isAndroid) {
        e.preventDefault();
        if (!e.repeat) window.dispatchEvent(new Event('pose-toggle-properties'));
        return;
      }
      if (k === 'g' || k === 'r') {
        e.preventDefault();
        runtime.current?.beginTransform(k === 'g' ? 'translate' : 'rotate');
        return;
      }
      if (k === 'h') {
        e.preventDefault();
        studio.hideSelected(e.shiftKey);
        return;
      }
      if (k === 'i' || k === 'k') {
        e.preventDefault();
        studio.showKeyframeMenu(pointer.current.x, pointer.current.y);
        return;
      }
      if (e.code === 'NumpadDecimal' || k === 'f') {
        e.preventDefault();
        runtime.current?.frameSelected();
        return;
      }
      if (k === 'home') {
        e.preventDefault();
        runtime.current?.resetView();
        return;
      }
    }
  }
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase();
    if (key === 'c') {
      e.preventDefault();
      e.shiftKey ? studio.copyPose('rig') : studio.copySelectedPose();
      return;
    }
    if (key === 'v') {
      e.preventDefault();
      e.shiftKey ? runtime.current?.pasteMirroredPose() : studio.pastePose();
      return;
    }
    if (key === 'n') {
      e.preventDefault();
      if (runtime.current) newActionDialog();
      return;
    }
    if (key === 'tab') {
      e.preventDefault();
      const w = studio.state.workspace;
      if (w) {
        const i = w.openIds.indexOf(w.activeId);
        studio.activate(
          w.openIds[(i + (e.shiftKey ? -1 : 1) + w.openIds.length) % w.openIds.length],
        );
      }
      return;
    }
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    e.shiftKey ? studio.redo() : studio.undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    studio.redo();
    return;
  }
  const key = e.key.toLowerCase();
  if (key === ' ') {
    e.preventDefault();
    if (!e.repeat) studio.patch({ playing: !studio.state.playing });
  } else if (key === 'k') {
    e.preventDefault();
    studio.addKey();
  } else if (key === 'delete') {
    e.preventDefault();
    studio.removeKey();
  } else if (key === 'arrowleft') {
    e.preventDefault();
    studio.setFrame(e.shiftKey ? 0 : studio.state.frame - 1);
  } else if (key === 'arrowright') {
    e.preventDefault();
    studio.setFrame(e.shiftKey ? (studio.state.project?.end ?? 96) : studio.state.frame + 1);
  } else if (key === 'home') {
    e.preventDefault();
    studio.setFrame(0);
  } else if (key === 'end') {
    e.preventDefault();
    studio.setFrame(studio.state.project?.end ?? 96);
  } else if (key === 'w') studio.patch({ mode: 'translate' });
  else if (key === 'e') studio.patch({ mode: 'rotate' });
  else if (key === 'q') studio.patch({ mode: 'select' });
  else if (key === 'f') runtime.current?.frameSelected();
}

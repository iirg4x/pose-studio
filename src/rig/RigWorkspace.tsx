import { useRef, useState, useEffect, useImperativeHandle, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Download, FolderOpen, Save, X } from 'lucide-react';
import { useModalFocus } from '../hooks/modalFocus';
import { importMesh, disposeMesh } from './meshIO';
import { readSession, propose, saveProject, saveGlb } from './files';
import type { RigMode } from './jobs';
import { useRigEditor } from './useRigEditor';
import { RigStage } from './RigStage';
import { RigInspector } from './RigInspector';
import { RigTimeline } from './RigTimeline';
import './rig.css';

export type RigCommands = {
  pick: () => void;
  save: () => void;
  undo: () => void;
  redo: () => void;
  exportFile: () => void;
};
type Props = {
  open: boolean;
  close: () => void;
  setup: boolean;
  setSetup: (v: boolean) => void;
  toolbar: HTMLElement | null;
  controls: RefObject<RigCommands | null>;
  onDirty: (v: boolean) => void;
  originalModel: string;
};
export default function RigWorkspace({
  open,
  close,
  setup,
  setSetup,
  toolbar,
  controls,
  onDirty,
  originalModel,
}: Props) {
  const confirm = useRef<HTMLDivElement>(null),
    picker = useRef<HTMLInputElement>(null),
    obstaclePicker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [pending, setPending] = useState<File>();
  const editor = useRigEditor(open, setup ? 'rig' : 'motion', (m) => setSetup(m === 'rig'));
  const { session, mode, binding, frames, undo, redo } = editor;
  const { mesh, doc } = session;
  useModalFocus({
    rootRef: confirm,
    enabled: open && !!pending,
    onEscape: () => setPending(undefined),
  });
  useEffect(() => onDirty(editor.dirty), [editor.dirty, onDirty]);
  const locked = !!busy || !!pending;
  const rig = mode === 'rig';
  async function work(label: string, job: () => Promise<void>) {
    editor.stop();
    setBusy(label);
    setError('');
    try {
      await job();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finish this action.');
    } finally {
      setBusy('');
    }
  }
  function load(file: File) {
    setPending(undefined);
    void work('Opening mesh...', async () => editor.replace(await readSession(file)));
  }
  function request(file?: File) {
    if (!file || locked) return;
    if (editor.dirty) {
      editor.stop();
      setPending(file);
    } else load(file);
  }
  function suggest(method: RigMode) {
    void work('Fitting skeleton...', async () => {
      const joints = await propose(mesh, method);
      editor.change({ ...doc, joints, pins: [0], keys: [], paint: undefined });
      editor.inspector.select(0);
      editor.timeline.seek(0);
    });
  }
  function save() {
    try {
      saveProject(session);
      editor.markSaved(doc);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this rig.');
    }
  }
  const message = error || editor.error;
  const exportTitle = rig ? 'Export rigged GLB' : 'Export animated GLB';

  function loadObstacle(file: File) {
    void work('Reading obstacle...', async () => {
      const data = await importMesh(file);
      try {
        editor.change({
          ...doc,
          contacts: 'mesh',
          obstacle: {
            name: data.name,
            positions: data.positions,
            triangles: data.triangles,
            offset: [0, doc.settings.ground, 0],
            scale: 0.5,
          },
        });
      } finally {
        disposeMesh(data);
      }
    });
  }
  const exportFile = () => {
    if (!locked && binding && (rig || frames))
      void work('Writing GLB...', () => saveGlb(session, binding, rig ? null : frames!));
  };
  useImperativeHandle(controls, () => ({
    pick: () => {
      if (!locked) picker.current?.click();
    },
    save: () => {
      if (!locked) save();
    },
    exportFile,
    undo: () => {
      if (!locked) undo();
    },
    redo: () => {
      if (!locked) redo();
    },
  }));
  useEffect(() => {
    if (!open || locked) return;
    function handle(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 's') {
          e.preventDefault();
          save();
        }
        if (k === 'z' || k === 'y') {
          e.preventDefault();
          if (k === 'y' || e.shiftKey) redo();
          else undo();
        }
      } else if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        editor.toggle();
      }
    }
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  });
  if (!open) return null;
  const actions = (
    <div className="rig-actions">
      <select
        aria-label="Preview model"
        title="Animation model"
        value="custom"
        disabled={locked}
        onChange={() => close()}
      >
        <option value="custom">
          {editor.dirty ? '* ' : ''}
          {mesh.name}
        </option>
        <option value="original">{originalModel}</option>
      </select>
      <button
        className="rig-open"
        aria-label="Open mesh"
        disabled={locked}
        title="Open GLB, embedded glTF, FBX, OBJ or .poserig"
        onClick={() => picker.current?.click()}
      >
        <FolderOpen />
        <span>Open mesh</span>
      </button>
      <button
        aria-label="Save rig project"
        title="Save editable .poserig project with mesh"
        disabled={locked}
        onClick={save}
      >
        <Save />
      </button>
      <button
        className="rig-primary"
        title={exportTitle}
        aria-label={exportTitle}
        disabled={locked || !binding || (!rig && !frames)}
        onClick={exportFile}
      >
        <Download />
        <span>{rig ? 'Export rig' : 'Export GLB'}</span>
      </button>
    </div>
  );
  return (
    <main
      className="rig-workspace"
      aria-label={rig ? 'Character setup' : 'Animate'}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        request(e.dataTransfer.files[0]);
      }}
    >
      {toolbar && createPortal(actions, toolbar)}
      <input
        hidden
        type="file"
        ref={obstaclePicker}
        accept=".obj,.glb,.gltf,.fbx"
        aria-label="Obstacle mesh"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file && !locked) loadObstacle(file);
        }}
      />
      <input
        hidden
        ref={picker}
        type="file"
        accept=".obj,.glb,.gltf,.fbx,.poserig"
        onChange={(e) => {
          request(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <div className="rig-body">
        <div className="rig-editor">
          <RigStage
            {...editor.stage}
            status={busy || (message ? '' : editor.status)}
            locked={locked}
          />
        </div>
        <div className="rig-sidebar" inert={locked}>
          <RigInspector
            {...editor.inspector}
            name={mesh.name}
            suggest={suggest}
            pickObstacle={() => obstaclePicker.current?.click()}
          />
        </div>
      </div>
      {rig ? (
        <div className="rig-info">
          <span>{mesh.name}</span>
          <span>{(mesh.positions.length / 3).toLocaleString()} vertices</span>
          <span>{(mesh.triangles.length / 3).toLocaleString()} faces</span>
          <button disabled={locked || !editor.history.past.length} onClick={undo}>
            Undo
          </button>
          <button disabled={locked || !editor.history.future.length} onClick={redo}>
            Redo
          </button>
        </div>
      ) : (
        <div inert={locked}>
          <RigTimeline {...editor.timeline} />
        </div>
      )}
      {message && (
        <div className="rig-error" role="alert">
          {message}
          {error && (
            <button onClick={() => setError('')} aria-label="Dismiss error">
              <X />
            </button>
          )}
        </div>
      )}
      {pending && (
        <div
          className="rig-confirm"
          role="dialog"
          aria-modal="true"
          aria-label="Replace rig"
          ref={confirm}
        >
          <div>
            <strong>Replace this rig?</strong>
            <p>
              Opening {pending.name} will discard unsaved edits. Save a .poserig project to keep
              them.
            </p>
            <div className="rig-row">
              <button onClick={() => setPending(undefined)}>Cancel</button>
              <button onClick={() => load(pending)}>Discard</button>
              <button
                className="rig-primary"
                onClick={() => {
                  setPending(undefined);
                  save();
                }}
              >
                Save current
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Download, FolderOpen, Redo2, Save, Undo2, X } from 'lucide-react';
import { useModalFocus } from '../hooks/modalFocus';
import { readSession, propose, saveProject, saveGlb } from './files';
import type { RigMode } from './jobs';
import { useRigEditor } from './useRigEditor';
import { RigStage } from './RigStage';
import { RigInspector } from './RigInspector';
import { RigTimeline } from './RigTimeline';
import './rig.css';

export default function RigWorkspace({ open, close }: { open: boolean; close: () => void }) {
  const shell = useRef<HTMLDivElement>(null),
    picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [pending, setPending] = useState<File>();
  const editor = useRigEditor(open);
  const { session, mode, binding, frames, history, undo, redo } = editor;
  const { mesh, doc } = session;
  const leave = () => {
    if (!busy) {
      editor.stop();
      if (pending) setPending(undefined);
      else close();
    }
  };
  useModalFocus({ rootRef: shell, enabled: open, onEscape: leave });
  if (!open) return null;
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
      editor.change({ ...doc, joints, pins: [0], keys: [] });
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
  return createPortal(
    <div
      className="rig-workspace"
      role="dialog"
      aria-modal="true"
      aria-label="Rig and Motion"
      ref={shell}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        request(e.dataTransfer.files[0]);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (locked || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
          return;
        if (e.metaKey || e.ctrlKey) {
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
      }}
    >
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
      <header className="rig-head">
        <button
          aria-label="Back to Pose Studio"
          title="Back to Pose Studio"
          disabled={locked}
          onClick={leave}
        >
          <ArrowLeft />
        </button>
        <strong>Rig &amp; Motion</strong>
        <span className="rig-name" title={mesh.name}>
          {editor.dirty ? '* ' : ''}
          {mesh.name}
        </span>
        <button
          aria-label="Undo rig edit"
          title="Undo"
          disabled={locked || !history.past.length}
          onClick={undo}
        >
          <Undo2 />
        </button>
        <button
          aria-label="Redo rig edit"
          title="Redo"
          disabled={locked || !history.future.length}
          onClick={redo}
        >
          <Redo2 />
        </button>
        <span className="rig-divider" />
        <button
          className="rig-open"
          disabled={locked}
          title="Open GLB, embedded glTF, FBX, OBJ or .poserig"
          onClick={() => picker.current?.click()}
        >
          <FolderOpen />
          Open mesh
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
          onClick={() =>
            void work('Writing GLB...', () => saveGlb(session, binding!, rig ? null : frames!))
          }
        >
          <Download />
          <span>{rig ? 'Export rig' : 'Export motion'}</span>
        </button>
      </header>
      <div className="rig-body">
        <div className="rig-editor">
          <RigStage
            {...editor.stage}
            status={busy || (message ? '' : editor.status)}
            locked={locked}
          />
          {rig ? (
            <div className="rig-info">
              <span>{mesh.name}</span>
              <span>{(mesh.positions.length / 3).toLocaleString()} vertices</span>
              <span>{(mesh.triangles.length / 3).toLocaleString()} faces</span>
            </div>
          ) : (
            <div inert={locked}>
              <RigTimeline {...editor.timeline} />
            </div>
          )}
        </div>
        <div className="rig-sidebar" inert={locked}>
          <RigInspector {...editor.inspector} suggest={suggest} />
        </div>
      </div>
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
        <div className="rig-confirm">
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
    </div>,
    document.body,
  );
}

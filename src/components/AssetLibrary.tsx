import { importModel, missingTextures } from '../platform/imports';
import { useState } from 'react';
import {
  Box,
  Waypoints,
  PersonStanding,
  Clapperboard,
  Plus,
  X,
  ArrowUpRight,
  Eye,
  EyeOff,
  Trash2,
  LoaderCircle,
} from 'lucide-react';
import { useStudioChrome } from '../hooks';
import { studio } from '../core/store';
import { projectProps } from '../core/assets';
import type { ControlId } from '../core/model';
import type { StudioScene } from '../scene/StudioScene';
import './assets.css';

export function AssetLibrary({
  runtime,
  close,
  characterSetup,
  openRig,
  animationImport,
}: {
  runtime: StudioScene | null;
  close: () => void;
  characterSetup: () => void;
  openRig: () => void;
  animationImport: () => void;
}) {
  const s = useStudioChrome({ frame: 'none', edits: 'live' }),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  async function add(kind: 'character' | 'prop') {
    if (!runtime || busy) return;
    setBusy(kind);
    setError('');
    try {
      const desktop = window.studioDesktop;
      if (!desktop) throw Error('Use the desktop app to import local assets.');
      if (kind === 'character') {
        const file = await importModel('character');
        if (file) {
          await runtime.addRetargetCharacter(file.asset, file.name, file.data);
          characterSetup();
          if (file.missing.length) setError(missingTextures(file.missing));
          else close();
        }
      } else {
        const file = await importModel('prop');
        if (file) {
          await runtime.validateProp(file.data);
          studio.addProp({
            name: file.name.slice(0, 100),
            asset: file.asset,
            scale: 1,
            rotation: [0, 0, 0],
            offset: [0, 0, 0],
            visible: true,
          });
          if (file.missing.length) setError(missingTextures(file.missing));
          else close();
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  async function addTemplateGun() {
    if (!runtime || busy) return;
    setBusy('Unreal first-person gun');
    setError('');
    try {
      const asset = 'builtin-unreal-fp-gun';
      const data = await window.studioDesktop!.readCharacter(asset);
      await runtime.validateProp(data);
      studio.addProp({
        name: 'Unreal first-person gun',
        asset,
        scale: 1,
        rotation: [0, 0, 0],
        offset: [0, 0, 0],
        visible: true,
      });
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  const props = Object.entries(projectProps(s.project));
  return (
    <section
      className="asset-library standalone-panel"
      data-editor-overlay
      role="dialog"
      aria-label="Project assets"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) close();
      }}
    >
      <header>
        <Box size={16} />
        <strong>Project assets</strong>
        <button aria-label="Close assets" onClick={close} disabled={!!busy}>
          <X size={18} />
        </button>
      </header>
      <div className="asset-imports">
        <button disabled={!!busy} onClick={() => void add('character')}>
          <PersonStanding size={18} />
          <span>
            Character<small>Rigged FBX · glTF</small>
          </span>
          <Plus size={14} />
        </button>
        <button disabled={!!busy} onClick={() => void add('prop')}>
          <Box size={18} />
          <span>
            Prop<small>FBX · glTF · OBJ</small>
          </span>
          <Plus size={14} />
        </button>
        <button
          disabled={!!busy}
          onClick={() => {
            close();
            animationImport();
          }}
        >
          <Clapperboard size={18} />
          <span>
            Animation<small>FBX · glTF · BVH · Pose</small>
          </span>
          <Plus size={14} />
        </button>
      </div>
      {busy && (
        <p role="status">
          <LoaderCircle size={14} className="spin" />
          Importing {busy}…
        </p>
      )}
      {error && (
        <p className="retarget-error" role="alert">
          {error}
        </p>
      )}
      <div className="asset-scroll">
        <button className="asset-builtin" disabled={!!busy} onClick={openRig}>
          <Waypoints size={18} />
          <span>
            Animate custom mesh<small>Open a mesh, build a rig and animate</small>
          </span>
        </button>
        <h4>Built-in props</h4>
        <button
          className="asset-builtin"
          disabled={!!busy || !runtime}
          onClick={() => void addTemplateGun()}
          aria-label="Add Unreal first-person gun"
        >
          <Box size={20} aria-hidden="true" />
          <span>
            Unreal first-person gun<small>Epic Games · First Person template</small>
          </span>
          <Plus size={16} aria-hidden="true" />
          Add
        </button>
        <h4>
          Characters <small>{s.workspace?.characters?.length ?? 0}</small>
        </h4>
        {!s.workspace?.characters?.length && (
          <p>Import a rigged character, or animate with the built-in Manny reference.</p>
        )}
        {s.workspace?.characters?.map((c) => (
          <div className="asset-row" key={c.id}>
            <PersonStanding size={16} />
            <button
              onClick={() => {
                studio.selectPreviewCharacter(c.id);
                close();
              }}
            >
              {c.name}
            </button>
            <button
              title={'Set up ' + c.name}
              onClick={() => {
                studio.selectCharacter(c.id);
                characterSetup();
                close();
              }}
            >
              <ArrowUpRight size={15} />
            </button>
          </div>
        ))}
        <h4>
          Props in this action <small>{props.length}</small>
        </h4>
        {!props.length && (
          <p>No props yet. Imported objects receive their own transform and attachment tracks.</p>
        )}
        {props.map(([id, p]) => (
          <div className="asset-row prop" key={id}>
            <Box size={16} />
            <button
              onClick={() => {
                studio.selectControl(id as ControlId);
                close();
              }}
            >
              {p!.name}
            </button>
            <button
              aria-label={'Toggle ' + p!.name}
              onClick={() => studio.updateProp(id as ControlId, { visible: !p!.visible })}
            >
              {p!.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
            <button
              aria-label={'Remove ' + p!.name}
              onClick={() => studio.removeProp(id as ControlId)}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>
      <footer>Assets travel with your saved project.</footer>
    </section>
  );
}

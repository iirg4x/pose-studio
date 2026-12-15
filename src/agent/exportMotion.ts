import type { Matrix4 } from 'three';
import { decodeProject } from '../../shared/project-codec.mjs';
import { validateLibrary } from '../core/library';
import { bakeFbx } from './bakeFbx';
import { bakeGlb } from './bakeGlb';
import { orientation, position, round } from './contactGeometry';
import { loadAgentRig } from './headless';
import { validateMotion } from './validation';
import { sceneProps } from './sceneProps';
import { propPlacement } from './payloadBox';
import { matrix } from '../core/model';
import { startOfWalk } from './startOfWalk';

export type Compare = (i: number, at: (id: string) => Matrix4 | undefined) => void;

/** One checked take, with no mutations, shell paths or unrelated library data. */
export async function exportMotion(
  input: Uint8Array,
  model: Uint8Array,
  format: 'glb' | 'fbx',
  clipId?: string,
  substeps?: number,
  requireForces = false,
  presentation?: 'replay',
) {
  if (format !== 'glb' && format !== 'fbx') throw Error('Choose GLB or FBX.');
  const doc = validateLibrary(await decodeProject(input));
  const clip = doc.clips.find((c) => c.id === (clipId ?? doc.activeId));
  if (!clip) throw Error('Unknown clip ID.');
  const { project: p } = clip;
  if (p.editing !== 'body' || p.motionRig)
    throw Error(
      'Use an authoring Manny body clip. Custom-proportion and retargeted meshes use the editor export.',
    );
  if (Object.keys(clip.drafts).length)
    throw Error('Key or discard the unkeyed preview before exporting.');
  const requested = substeps ?? p.physicalModel?.substeps ?? 2;
  if (![1, 2, 3, 4].includes(requested)) throw Error('Choose one through four substeps.');
  if (presentation !== undefined && (presentation !== 'replay' || format !== 'glb'))
    throw Error('A presentation replay uses a GLB.');
  // Playback density is independent of the force solver's physical clock.
  // Sample and verify the original rig between every two display poses.
  const n = presentation === 'replay' ? 2 * requested : requested;
  const sampler = await loadAgentRig(model.slice().buffer);
  const modelSettings = {
    ...p.physicalModel,
    substeps: Math.max(requested, p.physicalModel?.substeps ?? 2),
  };
  const check = validateMotion(sampler, clip, undefined, undefined, { model: modelSettings });
  const props = format === 'glb' ? sceneProps(p) : [];
  const start = presentation
    ? startOfWalk(p.physicalModel?.contacts, !!p.loop?.enabled, p.fps, p.end)
    : undefined;
  const meta = {
    ...(start ? { start } : {}),
    format,
    clipId: clip.id,
    name: p.name,
    fps: p.fps,
    end: p.end,
    rateHz: p.fps * n,
    samples: p.end * n + 1,
    checked: 'clip',
    bones: sampler.rig.bones.size,
    floorY: check.physics?.floorY,
    massKg: check.physics?.totalKg,
    ...(check.physics
      ? {
          forces: {
            sampleHz: check.physics.sampleHz,
            dynamicSamples: check.physics.dynamicSamples,
            complete: check.physics.coverage.complete,
            gaps: check.physics.coverage.gaps,
          },
        }
      : {}),
    rootMotion: 'keep',
    ...(check.physics?.presses ? { presses: check.physics.presses } : {}),
    ...(check.physics?.loopTravel ? { loopTravel: check.physics.loopTravel } : {}),
    mesh: format === 'glb',
    otherAssets: props.length > 0,
    ...(props.length ? { props: props.map((q) => q.id) } : {}),
  };
  if (!check.ok) return { report: { ...meta, ok: false, failures: check.failures } };
  if (requireForces && !check.physics?.coverage.complete)
    return {
      report: {
        ...meta,
        ok: false,
        reason: 'Incomplete force coverage. Inspect forces.gaps and recheck the clip.',
        failures: check.failures,
      },
    };
  let maxMm = 0,
    maxDeg = 0,
    checked = 0;
  const compare: Compare = (i, at) => {
    const values = sampler.solve(clip, i / n);
    const compareNode = (id: string, source: Matrix4) => {
      const read = at(id);
      if (!read) throw Error('Missing transform on import: ' + id);
      const mm = position(read).distanceTo(position(source)) * 1000;
      const deg = (orientation(read).angleTo(orientation(source)) * 180) / Math.PI;
      if (!Number.isFinite(mm + deg) || mm > 0.1 || deg > 0.02)
        throw Error(
          'Export mismatch on ' +
            id +
            ' at frame ' +
            i / n +
            ' (' +
            round(mm) +
            ' mm, ' +
            round(deg) +
            ' deg).',
        );
      maxMm = Math.max(mm, maxMm);
      maxDeg = Math.max(deg, maxDeg);
    };
    for (const [id, bone] of sampler.rig.bones) compareNode(id, bone.matrixWorld);
    for (const { id, asset } of props)
      compareNode(id, matrix(values[id]).multiply(propPlacement(asset)));
    checked++;
  };
  const output =
    format === 'glb'
      ? await bakeGlb(sampler, clip, model, n, compare)
      : await bakeFbx(sampler, clip, n, compare);
  if (checked !== meta.samples) throw Error('Incomplete export verification.');
  return {
    output,
    report: {
      ...meta,
      ok: true,
      verification: { samples: checked, maxMm: round(maxMm), maxDeg: round(maxDeg) },
      warnings: check.physics?.warnings,
    },
  };
}

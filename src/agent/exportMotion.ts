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
import { actorMotion } from './actorMotion';
import { actorAudit } from './actorAudit';
import type { ActorAsset } from './actorBody';

export type Compare = (i: number, at: (id: string) => Matrix4 | undefined) => void;

/** Named project assets only. Never resolve a file path from the project. */
export async function characterInput(
  name: string | undefined,
  read: (filename: string) => Promise<Uint8Array>,
): Promise<ActorAsset | undefined> {
  if (name === undefined) return;
  if (name !== 'male' && name !== 'female') throw Error('Choose --character male or female.');
  return { character: name, bytes: new Uint8Array(await read('example-fantasy-' + name + '.glb')) };
}

/** One checked take, with no mutations, shell paths or unrelated library data. */
export async function exportMotion(
  input: Uint8Array,
  model: Uint8Array,
  format: 'glb' | 'fbx',
  clipId?: string,
  substeps?: number,
  requireForces = false,
  presentation?: 'replay' | 'film',
  asset?: ActorAsset,
) {
  if (format !== 'glb' && format !== 'fbx') throw Error('Choose GLB or FBX.');
  if (asset && format !== 'glb') throw Error('The example characters use GLB export.');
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
  if (
    presentation !== undefined &&
    ((presentation !== 'replay' && !(asset && presentation === 'film')) || format !== 'glb')
  )
    throw Error('A presentation replay uses a GLB.');
  // Playback density is independent of the force solver's physical clock.
  // Sample and verify the original rig between every two display poses.
  // The example shoes have long levers. At a fast loop boundary a
  // coarse bake can introduce a velocity discontinuity at a toe tip.
  // Use one fitted path for inspection, export and both camera speeds.
  // An explicit export density is honoured, even when the check fails.
  const density = p.fps < 48 ? 4 : 2;
  const stride =
    presentation === 'replay' ? 2 : presentation === 'film' ? Math.ceil(density / requested) : 1;
  const n = asset && !presentation && substeps === undefined ? density : stride * requested;
  const sampler = await loadAgentRig(new Uint8Array(model).buffer);
  const modelSettings = {
    ...p.physicalModel,
    substeps: Math.max(requested, p.physicalModel?.substeps ?? 2),
  };
  const check = validateMotion(sampler, clip, undefined, undefined, { model: modelSettings });
  const props = format === 'glb' ? sceneProps(p) : [];
  const start =
    presentation === 'replay'
      ? startOfWalk(p.physicalModel?.contacts, !!p.loop?.enabled, p.fps, p.end)
      : undefined;
  if (asset && props.length) throw Error('Use a walk without scene props for the character pass.');
  const meta = {
    ...(start ? { start } : {}),
    format,
    ...(presentation === 'film' ? { displayStride: stride } : {}),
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
    ...(check.physics?.staircase ? { staircase: check.physics.staircase } : {}),
    ...(check.physics?.door ? { door: check.physics.door } : {}),
    ...(check.physics?.loopTravel ? { loopTravel: check.physics.loopTravel } : {}),
    mesh: format === 'glb',
    otherAssets: props.length > 0,
    ...(props.length ? { props: props.map((q) => q.id) } : {}),
  };
  if (!check.ok) return { report: { ...meta, ok: false, failures: check.failures } };
  if ((requireForces || asset) && !check.physics?.coverage.complete)
    return {
      report: {
        ...meta,
        ok: false,
        reason: 'Incomplete force coverage. Inspect forces.gaps and recheck the clip.',
        failures: check.failures,
      },
    };
  const motion = asset ? await actorMotion(sampler, clip, asset, n) : undefined;
  const transfer = motion ? { motion, audit: actorAudit(motion) } : undefined;
  try {
    let maxMm = 0,
      maxDeg = 0,
      checked = 0;
    const compare: Compare = (i, at) => {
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
      if (motion) {
        motion.display(i);
        for (const [id, bone] of motion.body.target.bones) compareNode(id, bone.matrixWorld);
        compareNode('PoseRoot', motion.body.target.root.matrixWorld);
      } else {
        const values = sampler.solve(clip, i / n);
        for (const [id, bone] of sampler.rig.bones) compareNode(id, bone.matrixWorld);
        for (const { id, asset } of props)
          compareNode(id, matrix(values[id]).multiply(propPlacement(asset)));
      }
      checked++;
    };
    const output =
      format === 'glb'
        ? await bakeGlb(sampler, clip, asset?.bytes ?? model, n, compare, transfer)
        : await bakeFbx(sampler, clip, n, compare);
    if (checked !== meta.samples) throw Error('Incomplete export verification.');
    const report = transfer?.audit.finish();
    const character =
      asset && motion && report
        ? {
            character: { id: asset.character, mapping: motion.body.mapping, ...report },
            bones: report.bones,
            ...(motion.cycle ? { loopTravel: report.rootTravelM } : {}),
            authoringRig: { bones: meta.bones, massKg: meta.massKg, forces: meta.forces },
          }
        : { character: undefined };
    if (report && !report.ok)
      return {
        report: {
          ...meta,
          ...character,
          ok: false,
          reason: 'The exported character failed its playback checks.',
          failures: report.failures,
        },
      };
    return {
      output,
      report: {
        ...meta,
        ...character,
        ok: true,
        verification: { samples: checked, maxMm: round(maxMm), maxDeg: round(maxDeg) },
        warnings: check.physics?.warnings,
      },
    };
  } finally {
    motion?.body.target.dispose();
  }
}

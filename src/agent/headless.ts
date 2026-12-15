import { Texture } from 'three';
import { decodeProject, encodeProject } from '../../shared/project-codec.mjs';
import { blankProject } from '../core/assets';
import { library, refreshBases, validateLibrary, type AnimationLibrary } from '../core/library';
import { validateProject } from '../core/model';
import { sceneProps } from './sceneProps';
import { encode64, restoreAssets } from '../platform/portableAssets';
import { installPoseResolvers } from '../scene/poseResolvers';
import { MannyRig } from '../scene/rig';
import { fullSkinLoader } from '../scene/skinInfluences';
import { runOperations } from './commands';
import { validateMotion } from './validation';
import { fields } from './keys';
import { PoseSampler } from './poseSampler';

/** Parse the shipped rig and skin without requiring an image decoder, browser or GPU. */
export function parseBody(data: ArrayBuffer) {
  const loader = fullSkinLoader().register(() => ({
    name: 'HeadlessRigTextures',
    loadTexture: async () => new Texture(),
  }));
  return loader.parseAsync(data, '');
}
export async function loadAgentRig(data: ArrayBuffer) {
  const { scene } = await parseBody(data);
  installPoseResolvers(scene);
  return new PoseSampler(new MannyRig(scene));
}

export async function runJob(
  sampler: PoseSampler,
  job: unknown,
  input?: Uint8Array,
  clipId?: string,
  save = false,
) {
  fields(job, ['create', 'operations']);
  let workspace: AnimationLibrary;
  let metadata: Record<string, unknown> = {};
  if (input) {
    if (job.create !== undefined) throw Error('Choose an input file or create a new animation.');
    const parsed = await decodeProject(input);
    workspace = validateLibrary(parsed);
    // Check embedded GLBs and hashes in memory. Carry the original encoded bytes through
    // without writing to browser storage, losing assets or looking up local paths.
    await restoreAssets({ ...parsed }, async () => {});
    if (parsed.version === 3) metadata = parsed;
    else if (parsed.characterAssets) metadata.characterAssets = parsed.characterAssets;
  } else {
    fields(job.create, ['name', 'fps', 'end']);
    const project = validateProject({ ...blankProject(sampler.rig.restControls), ...job.create });
    workspace = library(project);
    workspace.name = project.name;
  }
  const clip = workspace.clips.find((c) => c.id === (clipId ?? workspace.activeId));
  if (!clip) throw Error('Unknown clip ID. Run describe on the active clip to list IDs.');
  const { project, ...result } = runOperations(
    { project: clip.project, frame: clip.frame, drafts: clip.drafts },
    sampler,
    job.operations,
  );
  if (result.edited) {
    clip.project = project;
    refreshBases(workspace);
  }
  // A successful edit or a single checked pose is not a check of the exported animation.
  if (save && (result.checked !== 'clip' || (result.edited && clip.project !== project))) {
    const checked = [...result.results]
      .reverse()
      .find(
        (entry) =>
          entry.op === 'audit' ||
          entry.op === 'validate' ||
          entry.op === 'balance' ||
          entry.op === 'walk' ||
          entry.op === 'stairs' ||
          entry.op === 'door' ||
          entry.op === 'jump' ||
          entry.op === 'react' ||
          entry.op === 'spine' ||
          entry.op === 'look' ||
          entry.op === 'glance' ||
          entry.op === 'gesture' ||
          entry.op === 'press' ||
          entry.op === 'stabilize' ||
          entry.op === 'refineWalk' ||
          entry.op === 'fix',
      );
    const preserveAudit = result.checked === 'clip' && checked?.op === 'audit';
    const validation = validateMotion(
      sampler,
      clip,
      undefined,
      undefined,
      preserveAudit ? { model: clip.project.physicalModel ?? {} } : undefined,
    );
    result.results.push({ op: 'validate', ...validation });
    result.ok = validation.ok;
    result.checked = 'clip';
  }
  if (save && result.edited)
    for (const {
      model: { bytes, hash },
    } of sceneProps(clip.project)) {
      metadata.characterAssets = {
        ...((metadata.characterAssets as Record<string, string> | undefined) ?? {}),
        [hash]: encode64(bytes),
      };
    }
  const output = save ? await encodeProject({ ...metadata, ...workspace }) : undefined;
  return {
    report: {
      version: 1,
      clipId: clip.id,
      name: project.name,
      fps: project.fps,
      end: project.end,
      clips: workspace.clips.map((c) => ({ id: c.id, name: c.project.name })),
      ...result,
    },
    output,
  };
}

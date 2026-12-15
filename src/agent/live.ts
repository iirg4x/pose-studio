import { encodeProject } from '../../shared/project-codec.mjs';
import {
  collectPropControlIds,
  commitPropControls,
  withProposedPropControls,
} from '../core/controls';
import { sceneProps } from './sceneProps';
import type { StudioStore } from '../core/store';
import { embedAssets } from '../platform/portableAssets';
import type { MannyRig } from '../scene/rig';
import { runOperations, type Operation } from './commands';
import { fields } from './keys';
import { checkFrame, PoseSampler } from './poseSampler';

interface Options {
  dryRun?: boolean;
  expectedVersion?: string;
}

/** In-process access for a local dev tab. No HTTP endpoint, message listener or filesystem access. */
export function liveAgent(store: StudioStore, createRig: () => MannyRig) {
  let sampler: PoseSampler | undefined;
  function current() {
    const { project, frame, drafts, ready, interacting, opening, retargetMode } = store.state;
    if (!ready || !project || opening || interacting || retargetMode)
      throw Error('Wait for the Animate workspace to be ready and finish any active gesture.');
    return { project, frame, drafts };
  }
  function version() {
    const { workspace, project } = store.state;
    return JSON.stringify([
      workspace?.activeId,
      project?.editing,
      project?.activeLayerId,
      store.authoredRevision,
    ]);
  }
  function prepare(operations: Operation[], options: Options) {
    const expected = version();
    fields(options, ['dryRun', 'expectedVersion']);
    if (options.dryRun !== undefined && typeof options.dryRun !== 'boolean')
      throw Error('dryRun must be boolean.');
    const source = current();
    if (options.expectedVersion !== undefined && options.expectedVersion !== version())
      throw Error('The active animation changed. Read it again before editing.');
    sampler ??= new PoseSampler(createRig());
    const rig = sampler;
    // Scope any newly introduced prop IDs to this transaction. A dry run,
    // failed import or stale asynchronous edit cannot register controls.
    const { project, ...result } = withProposedPropControls(
      [],
      () => runOperations(source, rig, operations),
      false,
    );
    const committed = result.edited && !options.dryRun;
    const assets = committed
      ? sceneProps(project).filter(
          ({ id, asset }) => source.project.props?.[id]?.asset !== asset.asset,
        )
      : [];
    function finish() {
      if (committed) {
        const live = current();
        if (
          expected !== version() ||
          live.project !== source.project ||
          Object.keys(live.drafts).length
        )
          throw Error('The active animation changed. Read it again before editing.');
        commitPropControls(collectPropControlIds(project));
        store.batch(() => {
          store.commit(project);
          if (store.state.project !== project) throw Error(store.state.message);
          store.patch({ playing: false, timelineSelection: [] });
        });
      }
      return { ...result, committed, version: version(), clipId: store.state.workspace?.activeId };
    }
    return { assets, finish };
  }
  return {
    run(operations: Operation[], options: Options = {}) {
      const edit = prepare(operations, options);
      if (edit.assets.length)
        throw Error('Use await poseStudioAgent.runWithAssets(...) to create scene props.');
      return edit.finish();
    },
    async runWithAssets(operations: Operation[], options: Options = {}) {
      const edit = prepare(operations, options);
      for (const {
        model: { hash, bytes },
      } of edit.assets) {
        if (!window.studioDesktop) throw Error('Project storage is not ready.');
        const saved = await window.studioDesktop.storeModel(bytes.slice());
        if (saved !== hash) throw Error('The stored prop did not match the generated asset.');
      }
      return edit.finish();
    },
    seek(frame: number) {
      const { project, drafts } = current();
      if (Object.keys(drafts).length)
        throw Error('Key or discard the unkeyed preview before seeking.');
      store.setFrame(checkFrame(project, frame), false);
    },
    async exportProject() {
      current();
      const data = store.documentSnapshot();
      if (!data || !window.studioDesktop) throw Error('Project storage is not ready.');
      return encodeProject(await embedAssets(data, window.studioDesktop.readCharacter));
    },
  };
}

import { buildSequence, type Step, type Path } from '../poseSequence';
import { liveMirrorLinks, makeMirrorLinks } from '../liveMirror';
import type { MirrorLink } from '../liveMirror';
import type { MirrorRest } from '../mirrorTimeline';
import { canInsertCurveKey } from '../curveLocks';
import { copyPoseTracks } from '../poseEdits';
import { keyLinkedControl, linkedPoseDrafts } from '../linkedPose';
import {
  authorLayerPosition,
  activeAnimationLayer,
  addAnimationLayer,
  keyingFrame,
  editLayerAllowed,
} from '../layers';
import { channelsFor, channelValue } from '../curves';
import { Matrix4 } from 'three';
import {
  IDS,
  controlParent,
  attachmentRest,
  clone,
  fromMatrix,
  forLayer,
  overlayPose,
  evaluate,
  putKey,
  rawForWorld,
  sample,
  switchParent,
  visibleControls,
  controlEnabled,
} from '../model';
import { CONTROLS } from '../controls';
import type { ControlId, ParentId, Pose, Project, Track } from '../model';
import { applyPose, capturePose } from '../library';
import { LayerStore } from './layers';

type Drafts = Partial<Record<ControlId, Pose>>;

/**
 * The raw value that leaves a control where the thing it follows put it. A prop
 * held in a hand rests in that hand: sending it to its default would fling it
 * away from its parent by whatever offset the attachment was captured at.
 */
function followingRest(track: Track, frame: number, template: Pose): Pose | undefined {
  const key = track.following?.filter((k) => k.frame <= frame).at(-1);
  return key?.target !== undefined && key.target !== 'native'
    ? fromMatrix(new Matrix4().fromArray(key.local), template)
    : undefined;
}
/** Pose edits: world/raw/layer edits, copy and paste, mirroring and rest reset. */
export class PosingStore extends LayerStore {
  copyPose(scope: 'control' | 'rig' = 'rig') {
    const s = this.state;
    if (!s.project) return;
    this.patch({
      clipboard: capturePose(s.project, s.frame, s.drafts, scope, s.selected),
      message:
        scope === 'rig'
          ? 'Rig pose copied, including props. Paste it into any animation.'
          : 'Control pose copied.',
    });
  }
  copySelectedPose() {
    const s = this.state,
      p = s.project,
      ids = this.selectedControls();
    if (!p) return;
    // With nothing usable selected (an imported clip opens on an IK hand its FK arm
    // has switched off), copying used to do nothing and say nothing, and Paste then
    // had nothing to paste. Copy the whole pose instead.
    if (!ids.length) {
      this.copyPose('rig');
      return;
    }
    if (ids.length === 1) {
      this.copyPose('control');
      return;
    }
    const stamp = capturePose(p, s.frame, s.drafts, 'rig', s.selected),
      values = evaluate(p, s.frame, s.drafts);
    stamp.poses = Object.fromEntries(ids.map((id) => [id, clone(values[id])]));
    delete stamp.modes;
    this.patch({ clipboard: stamp, message: 'Copied ' + ids.length + ' selected controls' });
  }
  pastePose(stamp = this.state.clipboard, respectAutoKey = false) {
    const s = this.state;
    if (!s.project || !stamp || !this.canEditLayer()) return;
    if (stamp.scope === 'rig' && stamp.layer !== s.project.editing) {
      this.patch({
        message:
          'Switch to ' +
          (stamp.layer === 'firstPerson' ? 'First person' : 'Full body') +
          ' to paste this rig pose.',
      });
      return;
    }
    const desired =
      stamp.scope === 'control' ? { [s.selected]: Object.values(stamp.poses)[0] } : stamp.poses;
    const poses = Object.fromEntries(
      Object.entries(desired).filter(([id]) => editLayerAllowed(s.project!, id as ControlId)),
    );
    if (!Object.keys(poses).length) return;
    const next = applyPose(
      s.project,
      s.frame,
      { ...stamp, scope: 'rig', poses },
      s.selected,
      s.drafts,
    );
    if (respectAutoKey && !s.autoKey) {
      const drafts = { ...s.drafts };
      for (const id of Object.keys(poses) as ControlId[])
        drafts[id] = sample(next.tracks[id], keyingFrame(next, s.frame));
      this.patch({ drafts, message: 'Pasted pose · unkeyed preview' });
    } else {
      this.commit(next, 'Pasted and keyed pose at frame ' + keyingFrame(next, s.frame));
      this.patch({ drafts: {}, ...this.poseEditPlayback() });
    }
  }
  insertSequence(steps: Step[], path: Path) {
    const { project, selected, frame, drafts, revision, playing } = this.state;
    if (!project || playing) throw Error('Pause playback to insert poses.');
    const next = buildSequence(project, selected, frame, steps, path, drafts);
    if (project.end !== next.end || path !== 'once') this.syncModifierLoops(next);
    this.commit(next, 'Inserted ' + steps.length + ' poses at frame ' + frame);
    if (revision === this.state.revision)
      throw Error(this.state.message || 'Could not insert poses.');
    this.patch({ drafts: {} });
  }
  savePose(name: string, scope: 'control' | 'rig' = 'rig') {
    const workspace = this.workspaceSnapshot(),
      s = this.state;
    if (!workspace || !s.project || !name.trim()) return;
    if (workspace.poses.length >= 200) {
      this.patch({ message: 'This project supports up to 200 saved poses.' });
      return;
    }
    const stamp = capturePose(s.project, s.frame, s.drafts, scope, s.selected);
    stamp.name = name.trim().slice(0, 100);
    workspace.poses.push(stamp);
    this.patch({ workspace, message: 'Saved pose “' + stamp.name + '” in this project.' });
  }
  removePose(id: string) {
    const workspace = this.workspaceSnapshot();
    const removed = workspace?.poses.find((pose) => pose.id === id);
    if (!workspace || !removed) return;
    this.beginWorkspaceHistoryEdit(workspace);
    workspace.poses = workspace.poses.filter((p) => p.id !== id);
    this.patch({ workspace, message: 'Saved pose removed · Undo to restore' });
  }
  resetSelected(kind: 'location' | 'rotation' | 'all') {
    const s = this.state;
    if (!s.project || !this.canEditLayer()) return;
    const ids = this.selectedControls().filter((id) => editLayerAllowed(s.project!, id));
    if (!ids.length) return;
    // Resetting everything that can be selected is a full pose reset. Some of the
    // imported skeleton is not shown in this view at all (the spine behind
    // first-person arms), yet the visible limbs hang from it.
    const reference = s.project.referencePose;
    if (reference && kind !== 'location') {
      const selectable = visibleControls(s.project.editing, s.project).filter(
        (id) => this.controlVisible(id) && controlEnabled(s.project!, id, s.frame),
      );
      if (selectable.length > 1 && selectable.every((id) => ids.includes(id)))
        for (const id of Object.keys(reference) as ControlId[]) if (!ids.includes(id)) ids.push(id);
    }
    // An IK limb of an imported clip is solved from its FK pose underneath. Those
    // FK controls are switched off and cannot be selected, so resetting the limb's
    // target takes them along: otherwise the arm would keep the clip's bend and roll.
    if (s.project.ikReference === 'fk' && s.project.referencePose && kind !== 'location')
      for (const id of [...ids]) {
        const control = CONTROLS[id];
        if (control.kind !== 'target' || !control.limb) continue;
        for (const other of IDS)
          if (
            CONTROLS[other].limb === control.limb &&
            CONTROLS[other].only === 'fk' &&
            !ids.includes(other) &&
            s.project.referencePose[other]
          )
            ids.push(other);
      }
    const next = clone(s.project),
      defaults = forLayer(this.resetProject, s.project.editing),
      drafts = { ...s.drafts };
    let changed = 0;
    // World-space rest targets are solved against current parents, so selected
    // parents (and root, which carries every body control) must settle first.
    const depth = (id: ControlId) => {
      if (id === 'root') return -1;
      let n = 0;
      for (let at: string = id, seen = new Set<string>(); at !== 'world' && !seen.has(at); n++) {
        seen.add(at);
        at = controlParent(next, at as ControlId, s.frame);
      }
      return n;
    };
    ids.sort((a, b) => depth(a) - depth(b));
    for (const id of ids) {
      const raw = clone(drafts[id] ?? sample(next.tracks[id], keyingFrame(next, s.frame))),
        resolved = this.restPose?.(id, kind, next, s.frame, drafts),
        rest =
          resolved ??
          (next.bodyBase ||
          (activeAnimationLayer(next)?.kind !== 'base' && !!next.layers) ||
          next.tracks[id].basis
            ? overlayPose()
            : (followingRest(next.tracks[id], keyingFrame(next, s.frame), raw) ??
              attachmentRest(next.tracks[id], keyingFrame(next, s.frame), raw) ??
              next.referencePose?.[id] ??
              defaults.tracks[id]?.keys[0] ??
              overlayPose()));
      const location =
          (resolved || kind !== 'rotation') && raw.p.some((v, i) => Math.abs(v - rest.p[i]) > 1e-8),
        rotation =
          (resolved || kind !== 'location') &&
          Math.abs(raw.q.reduce((sum, v, i) => sum + v * rest.q[i], 0)) < 1 - 1e-10;
      if (!location && !rotation) continue;
      if (resolved || kind !== 'rotation') raw.p = clone(rest.p);
      if (resolved || kind !== 'location') raw.q = clone(rest.q);
      if (resolved?.layerPosition !== undefined) raw.layerPosition = resolved.layerPosition;
      if (s.autoKey) {
        putKey(next.tracks[id], keyingFrame(next, s.frame), raw);
        delete drafts[id];
      } else drafts[id] = raw;
      changed++;
    }
    // Reset is a one-shot command. Repeating it must not toggle the pose, add
    // empty undo entries, create keys, or interrupt playback at an unchanged pose.
    if (!changed) {
      this.patch({ message: 'Selected controllers are already at rest ' + kind });
      return;
    }
    if (s.autoKey) this.commit(next);
    this.patch({
      drafts,
      ...this.poseEditPlayback(),
      message:
        'Reset ' +
        kind +
        ' on ' +
        changed +
        ' selected control(s)' +
        (s.autoKey ? '' : ' · unkeyed preview'),
    });
  }
  // Static layers and unkeyed previews stay live; only timed controller keys pause.
  protected poseKeyBlocked(id: ControlId, value: Pose) {
    const p = this.state.project!;
    if (!this.state.autoKey) return false;
    const frame = keyingFrame(p, this.poseEditFrame()),
      track = p.tracks[id],
      prior = sample(track, frame),
      changed = channelsFor(id, track).filter(
        (c) =>
          Math.abs(
            channelValue(value, c, track.rotationOrder) -
              channelValue(prior, c, track.rotationOrder),
          ) > 1e-7,
      );
    if (changed.length && changed.every((c) => !canInsertCurveKey(track, c, frame))) {
      this.patch({
        message:
          'New keys are locked here. Move to an existing key to edit it, or unlock the curve.',
      });
      return true;
    }
    return false;
  }
  protected poseChanged(id: ControlId, value: Pose) {
    const p = this.state.project!,
      prior = this.state.drafts[id] ?? sample(p.tracks[id], keyingFrame(p, this.poseEditFrame()));
    return (
      !!value.layerPosition !== !!prior.layerPosition ||
      [...value.p, ...value.q, ...value.grip, value.fov].some(
        (v, i) => Math.abs(v - [...prior.p, ...prior.q, ...prior.grip, prior.fov][i]) > 1e-8,
      )
    );
  }
  poseGestureChanged() {
    return this.gestureChanged || !!this.linkedGesture;
  }
  private linkedGesture?: { initial: Drafts; changed: Drafts };
  private linkedDrafts = new WeakMap<Pose, ControlId[]>();

  /** Preview a whole solve in one notification. Only materialize curves and
   * history once, when the drag is released or a one-shot edit is accepted. */
  editLinkedPose(project: Project, drafts: Drafts, targets: Drafts) {
    if (!this.state.project) return false;
    const changed = linkedPoseDrafts(
      project,
      this.poseEditFrame(),
      drafts,
      targets,
      this.state.selected,
    );
    const initial = this.linkedGesture?.initial ?? this.state.drafts;
    // Touch and modal transforms restore their own detached snapshot on
    // cancellation. Give those copies the same draft membership as the originals.
    if (!this.linkedGesture && drafts !== initial)
      for (const id of Object.keys(drafts) as ControlId[]) {
        const copy = drafts[id];
        const group = this.draftGroup(initial[id]);
        if (copy && group) this.linkedDrafts.set(copy, group);
      }
    if (!Object.keys(changed).length) {
      if (this.linkedGesture) {
        this.linkedGesture = undefined;
        this.patch({ drafts: initial });
      }
      return false;
    }
    this.linkedGesture = { initial, changed };
    this.batch(() => {
      this.patch({ drafts: { ...initial, ...changed }, ...this.poseEditPlayback() });
      if (!this.gesture) this.acceptLinkedPose();
    });
    return true;
  }
  private acceptLinkedPose() {
    const { initial, changed } = this.linkedGesture!;
    this.linkedGesture = undefined;
    const ids = Object.keys(changed) as ControlId[];
    if (!this.state.autoKey) {
      // Keep consecutive, overlapping unkeyed drags together. Identity checks
      // make an independently replaced or discarded draft leave the group.
      const group = this.linkedSelection(ids, initial);
      for (const id of group) {
        const draft = this.state.drafts[id];
        if (draft) this.linkedDrafts.set(draft, group);
      }
      this.patch({ message: 'Unkeyed pose. Tap Key or press K to keep the whole movement.' });
      return;
    }
    const project = this.state.project!;
    const at = keyingFrame(project, this.poseEditFrame());
    const next = copyPoseTracks(project, ids);
    const drafts = { ...initial };
    for (const id of ids) {
      keyLinkedControl(next, id, at, changed[id]!);
      delete drafts[id];
    }
    const committed = this.commitTracks(next) !== false;
    this.patch({ drafts: committed ? drafts : initial });
  }
  override endGesture() {
    this.batch(() => {
      if (this.linkedGesture) this.acceptLinkedPose();
      super.endGesture();
    });
  }
  override cancelGesture() {
    this.batch(() => {
      if (this.linkedGesture) {
        const { initial } = this.linkedGesture;
        this.linkedGesture = undefined;
        this.patch({ drafts: initial });
      }
      super.cancelGesture();
    });
  }
  private draftGroup(draft?: Pose) {
    return draft && this.linkedDrafts.get(draft);
  }
  protected linkedSelection(ids: ControlId[], drafts = this.state.drafts) {
    const result = new Set(ids);
    for (const id of ids) {
      const group = this.draftGroup(drafts[id]);
      if (group)
        for (const other of group) if (this.draftGroup(drafts[other]) === group) result.add(other);
    }
    return [...result];
  }
  protected keyPoseDraft(project: Project, id: ControlId) {
    const { frame, drafts } = this.state;
    const at = keyingFrame(project, frame);
    const draft = drafts[id];
    if (draft && this.linkedDrafts.has(draft)) keyLinkedControl(project, id, at, draft);
    else putKey(project.tracks[id], at, draft ?? sample(project.tracks[id], frame));
  }
  setCameraMotion(enabled: boolean) {
    const p = this.state.project;
    if (p?.cameraBinding && p.cameraBinding.enabled !== enabled)
      this.commit(
        { ...p, cameraBinding: { ...p.cameraBinding, enabled } },
        enabled ? 'Source camera motion enabled' : 'Source camera motion disabled',
      );
  }
  editCameraFov(fov: number) {
    const original = this.state.project;
    if (!original || !Number.isFinite(fov)) return;
    const camera = evaluate(original, this.poseEditFrame(), this.state.drafts).camera;
    fov = Math.max(20, Math.min(120, fov));
    if (Math.abs(camera.fov - fov) < 1e-8) return;
    if (this.state.selected !== 'camera' || this.state.selection.length !== 1)
      this.selectControl('camera');
    // FOV is a direct camera edit: an implicit camera mask must not silently eat it.
    if (!editLayerAllowed(original, 'camera')) {
      let next = clone(original),
        layer = activeAnimationLayer(next);
      if (layer && editLayerAllowed(original) && layer.excluded.includes('camera'))
        layer.excluded = layer.excluded.filter((id) => id !== 'camera');
      else {
        next = addAnimationLayer(next, 'additive');
        layer = activeAnimationLayer(next)!;
        layer.name = 'Camera';
        layer.excluded = IDS.filter((id) => id !== 'camera');
        if (next.layers!.some((l) => l.solo && l.enabled)) layer.solo = true;
      }
      this.commit(next, 'Camera enabled for editing');
    }
    this.editWorld('camera', { ...camera, fov });
  }
  editWorld(id: ControlId, value: Pose) {
    const p = this.state.project;
    if (!p || !this.canEditLayer(id)) return;
    const raw = rawForWorld(p, id, this.poseEditFrame(), value, this.state.drafts);
    if (!this.poseChanged(id, raw) || this.poseKeyBlocked(id, raw)) return;
    if (this.state.autoKey) {
      const next = copyPoseTracks(p, [id]);
      putKey(next.tracks[id], keyingFrame(next, this.poseEditFrame()), raw);
      this.commitTracks(next);
      this.patch({ drafts: {}, ...this.poseEditPlayback() });
    } else
      this.patch({
        drafts: { ...this.state.drafts, [id]: raw },
        message: 'Unkeyed pose — press K to keep it.',
      });
  }
  editLayerOffset(id: ControlId, value: Pose) {
    const p = this.state.project;
    if (
      !p ||
      !p.tracks[id].additive ||
      !this.canEditLayer(id) ||
      !this.poseChanged(id, value) ||
      this.poseKeyBlocked(id, value)
    )
      return;
    if (this.state.autoKey) {
      const next = copyPoseTracks(p, [id]);
      if (
        value.p.some(
          (v, i) =>
            Math.abs(v - sample(p.tracks[id], keyingFrame(p, this.poseEditFrame())).p[i]) > 1e-8,
        ) &&
        authorLayerPosition(next, id)
      )
        value = { ...value, layerPosition: true };
      putKey(next.tracks[id], keyingFrame(next, this.poseEditFrame()), value);
      const drafts = { ...this.state.drafts };
      delete drafts[id];
      this.commit(next);
      this.patch({ drafts, ...this.poseEditPlayback() });
    } else {
      const layer = activeAnimationLayer(p),
        prior = this.state.drafts[id] ?? sample(p.tracks[id], keyingFrame(p, this.poseEditFrame()));
      if (
        layer?.kind !== 'base' &&
        (layer?.spaces?.[id] ?? layer?.space) === 'world' &&
        value.p.some((v, i) => Math.abs(v - prior.p[i]) > 1e-8)
      )
        value = { ...value, layerPosition: true };
      this.patch({
        drafts: { ...this.state.drafts, [id]: clone(value) },
        message: 'Unkeyed layer offset — press K to keep it.',
      });
    }
  }
  currentTransformPose() {
    const { project, selected, drafts } = this.state,
      frame = this.poseEditFrame();
    return project?.tracks[selected].additive
      ? clone(drafts[selected] ?? sample(project.tracks[selected], keyingFrame(project, frame)))
      : this.currentPose();
  }
  editRaw(id: ControlId, value: Pose) {
    const p = this.state.project;
    if (!p || !this.canEditLayer(id)) return;
    if (p.bodyBase || p.layers)
      value = rawForWorld(p, id, this.poseEditFrame(), value, this.state.drafts);
    if (!this.poseChanged(id, value) || this.poseKeyBlocked(id, value)) return;
    if (this.state.autoKey) {
      const next = copyPoseTracks(p, [id]);
      putKey(next.tracks[id], keyingFrame(next, this.poseEditFrame()), value);
      this.commitTracks(next);
      const drafts = { ...this.state.drafts };
      delete drafts[id];
      this.patch({ drafts, ...this.poseEditPlayback() });
    } else
      this.patch({
        drafts: { ...this.state.drafts, [id]: value },
        message: 'Unkeyed pose — press K to keep it.',
      });
  }
  follow(parent: ParentId) {
    const p = this.state.project;
    if (!p) return;
    if (!this.canEditLayer(this.state.selected)) return;
    const id = this.state.selected;
    try {
      let base = clone(p);
      for (const [key, value] of Object.entries(this.state.drafts))
        putKey(base.tracks[key as ControlId], keyingFrame(base, this.state.frame), value!);
      const next = switchParent(base, id, parent, this.state.frame);
      this.commit(
        next,
        parent === 'world'
          ? 'Released without changing the pose'
          : 'Attachment saved at frame ' + this.state.frame,
      );
      this.patch({ drafts: {} });
    } catch (e) {
      this.patch({ message: (e as Error).message + ' Choose another attachment.' });
    }
  }
  linkMirrors(ids: ControlId[], phase: MirrorLink['phase'], rest: MirrorRest) {
    const p = this.state.project;
    if (!p) return;
    try {
      const links = makeMirrorLinks(p, ids, phase, rest);
      this.commit(
        { ...p, mirrorLinks: { ...p.mirrorLinks, [p.editing]: links } },
        'Live mirror linked · edit the source side' +
          (phase ? ' · opposite side follows half a cycle later' : ''),
      );
      this.patch({ drafts: {}, timelineSelection: [] });
    } catch (e) {
      this.patch({ message: (e as Error).message });
    }
  }
  unlinkMirrors(targets: ControlId[]) {
    const p = this.state.project;
    if (!p) return;
    const links = liveMirrorLinks(p).filter((l) => !targets.includes(l.target));
    this.commit(
      { ...p, mirrorLinks: { ...p.mirrorLinks, [p.editing]: links } },
      'Mirror unlinked · original destination animation restored',
    );
    this.patch({ drafts: {}, timelineSelection: [] });
  }
  setMirrorPhase(targets: ControlId[], phase: MirrorLink['phase']) {
    const p = this.state.project;
    if (!p) return;
    this.commit(
      {
        ...p,
        mirrorLinks: {
          ...p.mirrorLinks,
          [p.editing]: liveMirrorLinks(p).map((l) =>
            targets.includes(l.target) ? { ...l, phase } : l,
          ),
        },
      },
      phase ? 'Mirror follows half a cycle later' : 'Mirror follows at the same frame',
    );
  }
}

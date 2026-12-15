import {
  bendIds,
  bendRule,
  validateBendRules,
  type BendId,
  type BendRules,
} from '../core/bendRules';
import {
  CONTROLS,
  withProposedPropControls,
  type ControlId,
  type LimbId,
  type LimbMode,
} from '../core/controls';
import { limitsForBone, validateBoneLimits, type BoneLimits } from '../core/boneLimits';
import { effectiveLimits, inspectBone } from './physics';
import { curveLockViolation } from '../core/curveLocks';
import { channelsFor, readCurve } from '../core/curves';
import { activeAnimationLayer, editLayerAllowed, keyingFrame } from '../core/layers';
import {
  clone,
  controlEnabled,
  controlLabel,
  limbMode,
  sample,
  validateProject,
  visibleControls,
  type Project,
} from '../core/model';
import { matchLimb } from '../core/rigMatching';
import { deleteTimelineKeys, moveTimelineKeys, trackFrames } from '../core/timelineKeys';
import { retimeTimelineKeys, type TimingEdit } from '../core/retime';
import { keyBend } from './bends';
import { fixMotion, validateMotion } from './validation';
import type { MotionProfile } from './boneTiming';
import { fields, keyControl, requireControl, type Interpolation, type KeyPatch } from './keys';
import {
  applicableBends,
  checkFrame,
  clipFrames,
  limbFor,
  type Clip,
  type PoseSampler,
} from './poseSampler';
import { copyPose, reach } from './posing';
import { balance, type BalanceOptions } from './balance';
import { physicalSettings, shape, type PhysicalModel } from './physicalModel';
import { stabilize, type StabilizeOptions } from './stabilize';
import { refineWalk, type RefineWalkOptions } from './refineWalk';
import { followPath, type PathOptions } from './worldTracks';
import { openDoor, type DoorOptions } from './door';
import { doorRanges } from './doorMotion';
import { climbStairs } from './stairs';
import { stairRanges, type StairOptions } from './stairPlan';
import { walk, type WalkOptions } from './footsteps';
import { planWalk, type PlanWalkOptions } from './planWalk';
import { batchChecks } from './batchChecks';
import { overgroundRanges } from './overgroundFeet';
import { jump, type JumpOptions } from './jump';
import { inspectSpine, sculptSpine, type SpineOptions } from './spine';
import { glance, type GlanceOptions, lookAt, type LookOptions } from './look';
import { press, type PressOptions } from './press';
import { gesture, type GestureOptions } from './gesture';
import { react, type ReactionOptions } from './reactionDrive';

export type Operation =
  | { op: 'describe' }
  | { op: 'audit'; trace?: boolean }
  | { op: 'gait' }
  | ({ op: 'refineWalk' } & RefineWalkOptions)
  | ({ op: 'stabilize' } & StabilizeOptions)
  | ({ op: 'path' } & PathOptions)
  | ({ op: 'spine' } & SpineOptions)
  | ({ op: 'glance' } & GlanceOptions)
  | ({ op: 'press' } & PressOptions)
  | ({ op: 'gesture' } & GestureOptions)
  | ({ op: 'look' } & LookOptions)
  | ({ op: 'react' } & ReactionOptions)
  | ({ op: 'planWalk' } & PlanWalkOptions)
  | ({ op: 'walk' } & WalkOptions)
  | ({ op: 'stairs' } & StairOptions)
  | ({ op: 'door' } & DoorOptions)
  | ({ op: 'jump' } & JumpOptions)
  | ({ op: 'balance' } & BalanceOptions)
  | {
      op: 'rules';
      set?: BendRules;
      bones?: BoneLimits;
      reset?: boolean;
      motion?: MotionProfile | null;
      physics?: PhysicalModel | null;
    }
  | { op: 'read'; frame: number; controls?: ControlId[]; bones?: string[] | 'all' }
  | {
      op: 'sample';
      controls?: ControlId[];
      bones?: string[] | 'all';
      from?: number;
      to?: number;
      substeps?: number;
    }
  | { op: 'retime'; controls: ControlId[]; from: number; to: number; edit: TimingEdit; at?: number }
  | { op: 'keys'; controls?: ControlId[] }
  | {
      op: 'reach';
      frame: number;
      control: ControlId;
      p: [number, number, number];
      strength?: number;
    }
  | { op: 'copyPose'; from: number; frame: number; controls?: ControlId[] }
  | {
      op: 'key';
      frame: number;
      controls?: Partial<Record<ControlId, KeyPatch>>;
      bends?: Partial<Record<BendId, number>>;
      interpolation?: Interpolation;
    }
  | { op: 'mode'; frame: number; limb: LimbId; mode: LimbMode }
  | { op: 'moveKey'; control: ControlId; frame: number; to: number }
  | { op: 'deleteKey'; control: ControlId; frame: number }
  | { op: 'validate'; frame?: number; motion?: MotionProfile }
  | { op: 'fix'; frame?: number };

const names: Record<Operation['op'], string[]> = {
  describe: [],
  audit: ['trace'],
  gait: [],
  press: [
    'side',
    'target',
    'from',
    'arrive',
    'leave',
    'to',
    'forceN',
    'direction',
    'requireMm',
    'travelM',
  ],
  gesture: [
    'side',
    'kind',
    'target',
    'from',
    'arrive',
    'leave',
    'to',
    'beats',
    'amplitude',
    'preserveSupport',
    'requireDeg',
  ],
  refineWalk: ['strength', 'favor', 'arms', 'gaze', 'roll', 'rise', 'relaxHands'],
  stabilize: ['plants', 'support', 'flight', 'iterations'],
  path: ['control', 'points', 'relativeTo', 'offset', 'ease', 'requireMm'],
  spine: ['points', 'weights', 'additive', 'responseHz', 'dampingRatio', 'preserveSupport'],
  glance: [
    'from',
    'arrive',
    'leave',
    'to',
    'target',
    'attention',
    'spineShare',
    'responseHz',
    'preserveSupport',
  ],
  look: [
    'points',
    'spineShare',
    'responseHz',
    'dampingRatio',
    'requireDeg',
    'preserveSupport',
    'lockGaze',
  ],
  react: ['posture', 'stanceWidth', 'stagger', 'responseSeconds', 'stiffnessNpm', 'dampingNsPm'],
  planWalk: [
    'steps',
    'cycle',
    'distance',
    'lead',
    'rhythm',
    'turn',
    'carry',
    'rest',
    'stepOver',
    'stanceWidth',
    'clearance',
  ],
  door: ['side', 'widthM', 'massKg', 'handleHeightM', 'openDeg', 'latchDeg', 'dampingPerS'],
  stairs: ['steps', 'lead', 'riseM', 'runM', 'widthM', 'clearanceM'],
  walk: [
    'steps',
    'cycle',
    'rhythm',
    'turn',
    'carry',
    'rest',
    'stepOver',
    'distance',
    'lead',
    'clearance',
    'stanceWidth',
    'drive',
    'stiffnessNpm',
    'dampingNsPm',
  ],
  jump: [
    'takeoff',
    'land',
    'tuck',
    'stanceWidth',
    'impulseNs',
    'loadSeconds',
    'stiffnessNpm',
    'dampingNsPm',
  ],
  balance: ['strength', 'carry', 'support', 'gait', 'runHips', 'soles'],
  rules: ['set', 'bones', 'reset', 'motion', 'physics'],
  read: ['frame', 'controls', 'bones'],
  sample: ['controls', 'bones', 'from', 'to', 'substeps'],
  retime: ['controls', 'from', 'to', 'edit', 'at'],
  keys: ['controls'],
  reach: ['frame', 'control', 'p', 'strength'],
  copyPose: ['from', 'frame', 'controls'],
  key: ['frame', 'controls', 'bends', 'interpolation'],
  mode: ['frame', 'limb', 'mode'],
  moveKey: ['control', 'frame', 'to'],
  deleteKey: ['control', 'frame'],
  validate: ['frame', 'motion'],
  fix: ['frame'],
};

function parseOperation(input: unknown) {
  fields(input);
  if (typeof input.op !== 'string' || !Object.hasOwn(names, input.op))
    throw Error('Unknown operation: ' + String(input.op));
  const op = input as Operation;
  fields(input, ['op', ...names[op.op]]);
  return op;
}

function controlsFor(p: Project, ids?: ControlId[]) {
  if (ids === undefined) return visibleControls(p.editing, p);
  if (!Array.isArray(ids)) throw Error('Expected an array of control IDs.');
  return [...new Set(ids.map((id) => requireControl(p, id)))];
}

function sampledFrames(clip: Clip, op: Extract<Operation, { op: 'sample' }>) {
  const p = clip.project,
    from = checkFrame(p, op.from ?? 0),
    to = checkFrame(p, op.to ?? p.end);
  const n = op.substeps ?? 1;
  if (from > to || ![1, 2, 3, 4].includes(n))
    throw Error('Use an ordered range and one through four substeps.');
  const frames = new Set(clipFrames(clip).filter((f) => f >= from && f <= to));
  frames.add(from);
  frames.add(to);
  for (let i = Math.ceil(from * n); i <= Math.floor(to * n); i++) frames.add(i / n);
  return [...frames].sort((a, b) => a - b);
}

/** Use the same timeline edit as the manual editor. Contact and load declarations
 * describe independent world events. The agent can explicitly revise them in rules. */
function retime(p: Project, op: Extract<Operation, { op: 'retime' }>) {
  const from = checkFrame(p, op.from),
    to = checkFrame(p, op.to);
  if (!Array.isArray(op.controls) || !op.controls.length || from > to)
    throw Error('Choose controls and an ordered frame range.');
  const ids = controlsFor(p, op.controls);
  const keys = ids.flatMap((id) =>
    trackFrames(p.tracks[id])
      .filter((frame) => frame >= from && frame <= to)
      .map((frame) => ({ id, frame })),
  );
  shape(op.edit);
  if (!['duplicate', 'scale', 'nudge', 'stagger'].includes(op.edit.kind))
    throw Error('Unknown timing edit.');
  const duplicate = op.edit.kind === 'duplicate';
  shape(
    op.edit,
    duplicate ? ['kind'] : op.edit.kind === 'scale' ? ['kind', 'factor'] : ['kind', 'frames'],
  );
  if (
    duplicate !== (op.at !== undefined) ||
    (duplicate && (!Number.isInteger(op.at) || op.at! < 0))
  )
    throw Error('Specify a destination frame at only for a duplicate.');
  if ((op.edit.kind === 'nudge' || op.edit.kind === 'stagger') && !Number.isInteger(op.edit.frames))
    throw Error('Use a whole frame offset.');
  return retimeTimelineKeys(p, keys, op.edit, op.at ?? 0);
}

function rules(p: Project) {
  return Object.fromEntries(bendIds.map((id) => [id, bendRule(id, p.bendRules)]));
}

function configure(sampler: PoseSampler, p: Project, op: Extract<Operation, { op: 'rules' }>) {
  if (op.reset !== undefined && typeof op.reset !== 'boolean')
    throw Error('reset must be boolean.');
  if (op.reset) {
    delete p.bendRules;
    delete p.boneLimits;
    delete p.motionProfile;
    delete p.physicalModel;
  }
  if (op.physics === null) delete p.physicalModel;
  else if (op.physics !== undefined) {
    shape(op.physics);
    const old = p.physicalModel;
    if (op.physics.tolerances !== undefined) shape(op.physics.tolerances);
    if (op.physics.air !== undefined) shape(op.physics.air);
    if (op.physics.spine !== undefined) shape(op.physics.spine);
    if (op.physics.maxMomentNm !== undefined) shape(op.physics.maxMomentNm);
    const next = clone({ ...old, ...op.physics });
    if (op.physics.air !== undefined) next.air = { ...old?.air, ...op.physics.air };
    if (op.physics.spine !== undefined) next.spine = { ...old?.spine, ...op.physics.spine };
    if (op.physics.tolerances !== undefined)
      next.tolerances = { ...old?.tolerances, ...op.physics.tolerances };
    if (op.physics.maxMomentNm !== undefined)
      next.maxMomentNm = { ...old?.maxMomentNm, ...op.physics.maxMomentNm };
    physicalSettings(sampler, { project: p, frame: 0, drafts: {} }, next);
    p.physicalModel = next;
  }
  if (op.motion === null) delete p.motionProfile;
  else if (op.motion !== undefined) {
    if (!['run', 'heldRun', 'transition'].includes(op.motion))
      throw Error('Unknown timing profile.');
    p.motionProfile = op.motion;
  }
  if (op.bones !== undefined) {
    fields(op.bones, [...sampler.rig.bones.keys()]);
    for (const [name, settings] of Object.entries(op.bones)) {
      fields(settings);
      p.boneLimits ??= {};
      p.boneLimits[name] = { ...p.boneLimits[name], ...settings };
    }
    validateBoneLimits(p.boneLimits);
  }
  if (op.set !== undefined) {
    fields(op.set, bendIds);
    for (const id of Object.keys(op.set) as BendId[]) {
      const changes = op.set[id];
      fields(changes, ['minDeg', 'maxDeg', 'enabled']);
      p.bendRules ??= {};
      p.bendRules[id] = { ...bendRule(id, p.bendRules), ...changes };
    }
    validateBendRules(p.bendRules);
  }
}

function describe(p: Project, frame: number) {
  return {
    name: p.name,
    rig: p.rig,
    view: p.editing,
    fps: p.fps,
    end: p.end,
    frame,
    layer: activeAnimationLayer(p)?.name ?? 'Base animation',
    operationFields: clone(names),
    ...(p.editing === 'body'
      ? { overground: clone(overgroundRanges), stairs: clone(stairRanges), door: clone(doorRanges) }
      : {}),
    units: {
      position: 'm',
      angles: 'deg',
      time: 'frames',
      up: '+Y',
      forward: '+Z',
      left: '+X',
      quaternion: 'xyzw',
    },
    rules: rules(p),
    ...(p.physicalModel ? { physics: clone(p.physicalModel) } : {}),
    controls: visibleControls(p.editing, p).map((id) => ({
      id,
      label: controlLabel(id, p),
      kind: CONTROLS[id].kind,
      bone: CONTROLS[id].bone,
      enabled: controlEnabled(p, id, frame),
      editable: editLayerAllowed(p, id),
      rotationOrder: p.tracks[id].rotationOrder ?? 'XYZ',
      frames: trackFrames(p.tracks[id]),
    })),
  };
}

function read(
  sampler: PoseSampler,
  clip: Clip,
  frame: number,
  ids: ControlId[],
  bones?: string[] | 'all',
) {
  const p = clip.project;
  const values = sampler.solve(clip, frame);
  const joints = bendIds.map((id) => sampler.measure(p, frame, id));
  if (bones === 'all') bones = [...sampler.rig.bones.keys()];
  if (bones !== undefined && (!Array.isArray(bones) || !bones.every((b) => typeof b === 'string')))
    throw Error('Expected "all" or an array of bone names.');
  return {
    frame,
    joints,
    ...(p.editing === 'body' ? { spine: inspectSpine(sampler.rig) } : {}),
    controls: Object.fromEntries(
      ids.map((id) => {
        const { p: position, q, grip, fov } = sample(p.tracks[id], keyingFrame(p, frame));
        const raw: KeyPatch = { p: position, q };
        if (id.startsWith('hand_')) raw.grip = grip;
        if (id === 'camera') raw.fov = fov;
        return [id, { raw, evaluated: values[id], enabled: controlEnabled(p, id, frame) }];
      }),
    ),
    bones: Object.fromEntries(
      (bones ?? []).map((name) => {
        const info = inspectBone(sampler.rig, p, frame, name, limitsForBone(name, p.boneLimits));
        return [
          name,
          { ...sampler.bone(name), control: info.control, mode: info.mode, metrics: info.metrics },
        ];
      }),
    ),
  };
}

function editKeys(clip: Clip, sampler: PoseSampler, op: Extract<Operation, { op: 'key' }>) {
  const p = clip.project,
    frame = checkFrame(p, op.frame);
  if (op.interpolation !== undefined && !['linear', 'step', 'bezier'].includes(op.interpolation))
    throw Error('Use linear, step or bezier interpolation.');
  const controls: Partial<Record<ControlId, string[]>> = {};
  if (op.controls !== undefined) {
    fields(op.controls);
    for (const [name, patch] of Object.entries(op.controls)) {
      const id = requireControl(p, name);
      controls[id] = keyControl(p, id, frame, patch!, op.interpolation);
    }
  }
  const bends = [];
  if (op.bends !== undefined) {
    fields(op.bends, bendIds);
    for (const id of Object.keys(op.bends) as BendId[]) {
      const mode = limbMode(p, limbFor(id), frame);
      const control =
        mode === 'ik'
          ? id.startsWith('elbow')
            ? 'hand_'
            : 'foot_'
          : id.startsWith('elbow')
            ? 'forearm_'
            : 'shin_';
      if (Object.hasOwn(controls, control + id.at(-1)))
        throw Error('Conflicting bend and control edits: ' + id);
      bends.push(keyBend(sampler, clip, frame, id, op.bends[id]!, op.interpolation));
    }
  }
  if (!bends.length && !Object.keys(controls).length)
    throw Error('Provide controls or bends to key.');
  return { frame, controls, bends };
}

function changeMode(clip: Clip, sampler: PoseSampler, op: Extract<Operation, { op: 'mode' }>) {
  const p = clip.project,
    frame = checkFrame(p, op.frame);
  if (!applicableBends(p).some((id) => limbFor(id) === op.limb) || !['ik', 'fk'].includes(op.mode))
    throw Error('Expected an available limb and ik or fk.');
  if (
    keyingFrame(p, frame) !== frame ||
    activeAnimationLayer(p)?.kind === 'pose' ||
    activeAnimationLayer(p)?.static
  )
    throw Error('Switch modes on an animated layer.');
  for (const id of visibleControls(p.editing, p)) {
    if (CONTROLS[id].limb !== op.limb) continue;
    const t = p.tracks[id];
    if (
      !editLayerAllowed(p, id) ||
      t.keyLock ||
      t.lockedChannels?.length ||
      Object.values(t.curves ?? {}).some((c) => c?.keyLock)
    )
      throw Error('Cannot match a driven, excluded or locked limb: ' + op.limb);
  }
  sampler.solve(clip, frame);
  return matchLimb(p, frame, op.limb, op.mode, sampler.rig);
}

/** One isolated transaction. A malformed operation or failed key request discards the batch.
 * A validation failure is data, so a following operation can correct it. */
export function runOperations(source: Clip, sampler: PoseSampler, operations: unknown) {
  if (!Array.isArray(operations) || !operations.length)
    throw Error('Provide a non-empty operations array.');
  return withProposedPropControls([], () => runTransaction(source, sampler, operations));
}
function runTransaction(source: Clip, sampler: PoseSampler, operations: unknown[]) {
  const clip = clone(source);
  let edited = false;
  const checks = batchChecks(sampler, clip, operations);
  let lastCheck: ReturnType<typeof validateMotion> | undefined;
  const results = operations.map((input: unknown, index) => {
    try {
      const op = parseOperation(input),
        p = clip.project;
      const mutate = () => {
        if (Object.keys(clip.drafts).length)
          throw Error('Key or discard the unkeyed preview before editing this clip.');
        edited = true;
        lastCheck = undefined;
      };
      switch (op.op) {
        case 'describe':
          return {
            op: op.op,
            ...describe(p, clip.frame),
            bones: [...sampler.rig.bones.keys()],
            boneLimits: effectiveLimits(sampler.rig, p),
          };
        case 'rules':
          if (
            op.set !== undefined ||
            op.bones !== undefined ||
            op.motion !== undefined ||
            op.physics !== undefined ||
            op.reset
          )
            mutate();
          configure(sampler, p, op);
          return {
            op: op.op,
            rules: rules(p),
            boneLimits: effectiveLimits(sampler.rig, p),
            ...(p.motionProfile ? { motion: p.motionProfile } : {}),
            ...(p.physicalModel ? { physics: clone(p.physicalModel) } : {}),
          };
        case 'read':
          return {
            op: op.op,
            ...read(sampler, clip, op.frame, controlsFor(p, op.controls), op.bones),
          };
        case 'sample': {
          const ids = controlsFor(p, op.controls === undefined ? [] : op.controls);
          return {
            op: op.op,
            fps: p.fps,
            frames: sampledFrames(clip, op).map((f) => read(sampler, clip, f, ids, op.bones)),
          };
        }
        case 'keys':
          return {
            op: op.op,
            tracks: Object.fromEntries(
              controlsFor(p, op.controls).map((id) => {
                const t = p.tracks[id];
                return [
                  id,
                  {
                    frames: trackFrames(t),
                    channels: Object.fromEntries(
                      channelsFor(id, t).map((c) => [c, clone(readCurve(t, c))]),
                    ),
                  },
                ];
              }),
            ),
          };
        case 'balance': {
          mutate();
          const response = balance(sampler, clip, op);
          lastCheck = checks.check(index);
          return { op: op.op, ...response, ...lastCheck };
        }
        case 'key':
          mutate();
          return { op: op.op, ...editKeys(clip, sampler, op) };
        case 'reach':
          mutate();
          return { op: op.op, ...reach(sampler, clip, op.frame, op.control, op.p, op.strength) };
        case 'copyPose':
          mutate();
          return {
            op: op.op,
            ...copyPose(
              clip,
              op.from,
              op.frame,
              op.controls === undefined ? undefined : controlsFor(p, op.controls),
            ),
          };
        case 'mode':
          mutate();
          clip.project = changeMode(clip, sampler, op);
          return op;
        case 'retime': {
          mutate();
          const result = retime(p, op);
          clip.project = result.project;
          return { op: op.op, end: result.project.end, selection: result.selection };
        }
        case 'moveKey':
        case 'deleteKey': {
          mutate();
          const id = requireControl(p, op.control),
            frame = checkFrame(p, op.frame);
          const frames = trackFrames(p.tracks[id]);
          if (!frames.includes(frame)) throw Error('No key at this frame: ' + id);
          const selection = [{ id, frame }];
          if (op.op === 'moveKey') {
            const to = checkFrame(p, op.to);
            if (frames.includes(to)) throw Error('Destination already has a key: ' + id);
            clip.project = moveTimelineKeys(p, selection, to - frame).project;
          } else {
            const deletion = deleteTimelineKeys(p, selection);
            if (deletion.kept) throw Error('Cannot remove the last key on a channel.');
            clip.project = deletion.project;
          }
          return { ...op, frames: trackFrames(clip.project.tracks[id]) };
        }
        case 'react':
        case 'jump':
        case 'walk': {
          mutate();
          const response =
            op.op === 'react'
              ? react(sampler, clip, op)
              : op.op === 'walk'
                ? walk(sampler, clip, op)
                : jump(sampler, clip, op);
          lastCheck = checks.check(index);
          return { op: op.op, ...response, ...lastCheck };
        }
        case 'door':
        case 'stairs': {
          mutate();
          const response =
            op.op === 'door' ? openDoor(sampler, clip, op) : climbStairs(sampler, clip, op);
          lastCheck = checks.check(index);
          return { op: op.op, ...response, ...lastCheck };
        }
        case 'press':
        case 'gesture': {
          mutate();
          const response =
            op.op === 'press' ? press(sampler, clip, op) : gesture(sampler, clip, op);
          lastCheck = checks.check(index);
          return { op: op.op, ...response, ...lastCheck };
        }
        case 'glance':
        case 'look':
        case 'spine': {
          mutate();
          const response =
            op.op === 'glance'
              ? glance(sampler, clip, op)
              : op.op === 'look'
                ? lookAt(sampler, clip, op)
                : sculptSpine(sampler, clip, op);
          lastCheck = checks.check(index);
          return { op: op.op, ...response, ...lastCheck };
        }
        case 'path': {
          mutate();
          return { op: op.op, ...followPath(sampler, clip, op) };
        }
        case 'refineWalk':
        case 'stabilize': {
          const wasEdited = edited;
          mutate();
          const result =
            op.op === 'refineWalk' ? refineWalk(sampler, clip, op) : stabilize(sampler, clip, op);
          edited = wasEdited || result.controls.length > 0;
          lastCheck = result.after;
          if (result.controls.length) clip.project.physicalModel ??= {};
          return { op: op.op, ...result, ok: result.after.ok };
        }
        case 'planWalk':
          if (p.editing !== 'body') throw Error('Plan a walk on a body project.');
          return { op: op.op, ...planWalk(op, p.fps, p.end, p.physicalModel?.floorY ?? 0) };
        case 'gait':
          return { op: op.op, ...checks.inspect(index) };
        case 'audit': {
          if (op.trace !== undefined && typeof op.trace !== 'boolean')
            throw Error('trace must be boolean.');
          lastCheck = checks.check(index, true, op.trace);
          return { op: op.op, ...lastCheck };
        }
        case 'validate': {
          lastCheck =
            op.frame === undefined && op.motion === undefined
              ? checks.check(index)
              : validateMotion(sampler, clip, op.frame, op.motion);
          return { op: op.op, ...lastCheck };
        }
        case 'fix': {
          const wasEdited = edited;
          mutate();
          const result = fixMotion(sampler, clip, op.frame);
          edited = wasEdited || result.changes.length > 0;
          lastCheck = result.after;
          return { op: op.op, ...result };
        }
      }
    } catch (error) {
      throw Error('operations[' + index + ']: ' + (error as Error).message);
    }
  });
  if (edited) {
    const locked = curveLockViolation(source.project, clip.project);
    if (locked) throw Error(locked);
    validateProject(clip.project, { takeOwnership: true });
  }
  return {
    project: clip.project,
    edited,
    results,
    ok: lastCheck?.ok ?? true,
    checked: lastCheck?.scope ?? null,
  };
}

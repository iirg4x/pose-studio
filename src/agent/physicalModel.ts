import { leverGrip } from './leverGrip';
import { doorIds, doorRanges, type Door } from './doorMotion';
import { stairBoxes, surfaceAt, type Staircase } from './treads';
import type { Q4, V3 } from '../core/model';
import { fields as inspectFields, validArray } from './keys';
import type { Clip, PoseSampler } from './poseSampler';

// Runtime key checks should not widen the statically typed optional properties.
export function shape(value: unknown, allowed?: readonly string[]): void {
  inspectFields(value, allowed);
}
const fields = shape;

export const sides = ['l', 'r'] as const;
export type Side = (typeof sides)[number];
export type Effector = `foot_${Side}` | `hand_${Side}`;
export type Patch = 'heel' | 'sole' | 'toe';
const trunkEfforts = ['spine_01', 'spine_03'];
export const effortBones = trunkEfforts.concat(
  sides.flatMap((s) =>
    ['upperarm', 'lowerarm', 'hand', 'thigh', 'calf', 'foot'].map((b) => b + '_' + s),
  ),
);

/** Offset is a material point in the named bone or prop's local frame. */
export interface Attachment {
  body: string;
  offset?: V3;
}

export interface Contact {
  effector: Effector;
  /** Optional solved finger bone. Its offset is measured in that bone's local frame. */
  marker?: string;
  from: number;
  to: number;
  patch?: Patch | 'roll';
  yawDeg?: number;
  offset?: V3;
  /** World point at entry, or a point in the reference body's local space. */
  target?: V3;
  relativeTo?: string;
}

export interface SpringPad {
  cap: `prop:press_cap_${Side}`;
  post: `prop:press_post_${Side}`;
  origin: V3;
  travelM: number;
}
export interface ExternalLoad extends Attachment {
  /** Linear vertical-panel plunger. forceN is the reaction at full travel. */
  spring?: SpringPad;
  envelope?: 'hold' | 'pulse';
  from: number;
  to: number;
  forceN: V3;
  torqueNm?: V3;
}

export interface Payload extends Attachment {
  massKg: number;
  /** Uniform box, centered on the mass and oriented in the attachment frame. */
  box?: {
    sizeM: V3;
    rotation?: Q4;
    prop?: string;
    handle?: { center: V3; spanM: number; radiusM: number };
  };
}

export interface WindKey {
  frame: number;
  windMps: V3;
}

/** Peak magnitude for a sine-squared pulse, or a sustained load. */
export function envelope(load: ExternalLoad, frame: number) {
  if (frame < load.from || frame > load.to) return 0;
  if (load.envelope !== 'pulse') return 1;
  return Math.sin((Math.PI * (frame - load.from)) / (load.to - load.from)) ** 2;
}

export type Obstacle =
  | { name: string; min: V3; max: V3; marginM?: number; prop?: string }
  | { name: string; center: V3; radius: number };

export const defaults = {
  driftMm: 5,
  gapMm: 6,
  penetrationMm: 5,
  overlapMm: 8,
  supportMm: 15,
  flightMps2: 0.75,
  flightTorqueNmPerKg: 0.35,
  peakBodyWeights: 5,
  seamMm: 5,
  seamDeg: 2,
  seamMps: 0.4,
};

/** Only agents opt a clip into physics. Editing and ordinary playback never run this model. */
export interface PhysicalModel {
  /** Older scenes retain their original mass model. New drives use regional masses. */
  trunk?: 'regional' | 'lumped';
  /** Motor response of the five spine rotations. */
  spine?: {
    frequencyScale?: number;
    dampingRatio?: number;
    flexionScale?: number;
    twistScale?: number;
  };
  air?: { densityKgM3?: number; dragAreaM2?: number; windMps?: V3; windKeys?: WindKey[] };
  massKg?: number;
  gravityMps2?: number;
  floorY?: number;
  friction?: number;
  groundVelocity?: V3;
  substeps?: number;
  /** Width of the central difference on each side of a measured sample. */
  dynamicsStep?: 'sample' | 'frame';
  contacts?: Contact[];
  loads?: ExternalLoad[];
  payloads?: Payload[];
  obstacles?: Obstacle[];
  staircase?: Staircase;
  door?: Door;
  selfCollision?: boolean;
  /** Surface fitted to Manny's heel, arch and articulated forefoot. */
  soleProfile?: 'flat' | 'contour';
  soles?: Record<Side, V3[]>;
  tolerances?: Partial<typeof defaults>;
  /** Per-character calibrated resultant joint moments at proximal limb joints. */
  maxMomentNm?: Record<string, number>;
}

export function vector(value: unknown, label: string, bound = 1e4): asserts value is V3 {
  if (!validArray(value, 3, bound)) throw Error('Expected three finite coordinates for ' + label);
}
export function range(x: number, key: string, lo: number, hi: number) {
  if (!Number.isFinite(x) || x < lo || x > hi)
    throw Error(`Invalid ${key}. Expected ${lo} to ${hi}.`);
  return x;
}

function list<T>(values: T[], key: string, max: number) {
  if (!Array.isArray(values) || values.length > max) throw Error('Invalid list: ' + key);
  return values;
}

export function physicalSettings(sampler: PoseSampler, clip: Clip, model: PhysicalModel) {
  fields(model, [
    'trunk',
    'air',
    'spine',
    'massKg',
    'gravityMps2',
    'floorY',
    'friction',
    'groundVelocity',
    'substeps',
    'dynamicsStep',
    'contacts',
    'loads',
    'payloads',
    'obstacles',
    'staircase',
    'door',
    'selfCollision',
    'soleProfile',
    'soles',
    'tolerances',
    'maxMomentNm',
  ]);
  const { project } = clip;
  const {
    trunk = 'lumped',
    air = {},
    spine = {},
    massKg = 75,
    gravityMps2 = 9.81,
    floorY = 0,
    friction = 0.8,
    groundVelocity = [0, 0, 0] as V3,
    substeps = 2,
    dynamicsStep = 'frame',
    selfCollision = true,
    contacts,
    loads = [],
    payloads = [],
    obstacles = [],
    staircase,
    door,
    soleProfile = 'flat',
    soles,
    tolerances = {},
    maxMomentNm = {},
  } = model;
  range(massKg, 'massKg', 0.1, 10000);
  if (!['regional', 'lumped'].includes(trunk)) throw Error('Use regional or lumped trunk mass.');
  fields(spine, ['frequencyScale', 'dampingRatio', 'flexionScale', 'twistScale']);
  const { frequencyScale = 1, dampingRatio = 0.78, flexionScale = 1, twistScale = 1 } = spine;
  range(frequencyScale, 'spinal frequency', 0.15, 3);
  range(twistScale, 'spinal twist response', 0, 2);
  range(dampingRatio, 'spinal damping', 0.08, 3);
  range(flexionScale, 'spinal flexion response', 0, 2);
  fields(air, ['densityKgM3', 'dragAreaM2', 'windMps', 'windKeys']);
  const { densityKgM3 = 1.225, dragAreaM2 = 0.5, windMps = [0, 0, 0] as V3 } = air;
  range(densityKgM3, 'air density', 0, 100);
  range(dragAreaM2, 'effective drag area', 0, 100);
  vector(windMps, 'air velocity', 300);
  if (air.windKeys !== undefined) {
    let last = -1;
    for (const key of list(air.windKeys, 'wind keys', 512)) {
      fields(key, ['frame', 'windMps']);
      if (!Number.isInteger(key.frame) || key.frame <= last || key.frame > project.end)
        throw Error('Order the wind keys on distinct frames inside the take.');
      vector(key.windMps, 'keyed air velocity', 300);
      last = key.frame;
    }
  }
  range(gravityMps2, 'gravityMps2', 0.01, 100);
  range(floorY, 'floorY', -1e4, 1e4);
  range(friction, 'friction', 0, 10);
  vector(groundVelocity, 'groundVelocity', 1000);
  if (groundVelocity[1] !== 0) throw Error('The floor accepts horizontal velocity only.');
  if (![1, 2, 3, 4].includes(substeps)) throw Error('Use one through four substeps per frame.');
  if (dynamicsStep !== 'frame' && dynamicsStep !== 'sample')
    throw Error('Use frame or sample for dynamicsStep.');
  if (typeof selfCollision !== 'boolean') throw Error('selfCollision must be boolean.');
  fields(tolerances, Object.keys(defaults));
  fields(maxMomentNm, effortBones);
  if (trunk !== 'regional' && trunkEfforts.some((id) => Object.hasOwn(maxMomentNm, id)))
    throw Error('Set trunk to regional to estimate spinal moments.');
  for (const [id, n] of Object.entries(maxMomentNm)) range(n, id + ' joint moment', 0, 1e7);
  for (const [name, x] of Object.entries(tolerances)) range(x, name, 0, 10000);

  const body = (name: string) => {
    if (
      typeof name !== 'string' ||
      !(
        sampler.rig.bones.has(name) ||
        (name.startsWith('prop:') &&
          Object.hasOwn(project.tracks, name) &&
          Object.hasOwn(project.props ?? {}, name))
      )
    )
      throw Error('Expected a solved bone or a project prop: ' + String(name));
  };
  const span = (c: { from: number; to: number }) => {
    if (
      !Number.isInteger(c.from) ||
      !Number.isInteger(c.to) ||
      c.from < 0 ||
      c.to > project.end ||
      c.to < c.from
    )
      throw Error('Use inclusive integer contact and load spans inside this clip.');
  };
  if (staircase !== undefined) {
    fields(staircase, ['prop', 'count', 'riseM', 'runM', 'widthM', 'startZ', 'landingM']);
    if (staircase.prop !== 'prop:staircase' || !Number.isInteger(staircase.count))
      throw Error('Use a whole number of steps and a matching staircase asset.');
    body(staircase.prop);
    range(staircase.count, 'stair count', 1, 24);
    range(staircase.riseM, 'stair rise', 0.01, 0.5);
    range(staircase.runM, 'stair run', 0.1, 2);
    range(staircase.widthM, 'stair width', 0.2, 10);
    range(staircase.startZ, 'stair origin', -1e4, 1e4);
    range(staircase.landingM, 'landing length', 0.1, 10);
    if (!contacts?.length || groundVelocity.some((x) => x !== 0))
      throw Error('Use declared foot contacts and a stationary floor on stairs.');
  }
  const treads = staircase ? stairBoxes(staircase, floorY) : [];
  if (contacts !== undefined) {
    const ranges = new Map<string, number>();
    for (const c of list(contacts, 'contacts', 512)) {
      fields(c, [
        'effector',
        'marker',
        'from',
        'to',
        'patch',
        'offset',
        'target',
        'relativeTo',
        'yawDeg',
      ]);
      span(c);
      if (!['foot_l', 'foot_r', 'hand_l', 'hand_r'].includes(c.effector))
        throw Error('Unknown contact effector.');
      if ((ranges.get(c.effector) ?? -1) >= c.from)
        throw Error('Order contacts without overlaps on ' + c.effector);
      ranges.set(c.effector, c.to);
      if (
        c.patch !== undefined &&
        (!c.effector.startsWith('foot') || !['heel', 'sole', 'toe', 'roll'].includes(c.patch))
      )
        throw Error('Foot patches are heel, sole, toe or roll.');
      if (c.yawDeg !== undefined) {
        if (c.patch !== 'roll') throw Error('Use a roll contact for a fixed shoe heading.');
        range(c.yawDeg, 'shoe heading', -360, 360);
      }
      if (c.patch === 'roll' && !c.target)
        throw Error('Give roll contacts a nominal flat sole center target.');
      if (c.marker !== undefined) {
        body(c.marker);
        if (
          !c.effector.startsWith('hand_') ||
          !/^(index|thumb|middle|ring|pinky)_0[123]_[lr]$/.test(c.marker) ||
          c.marker.at(-1) !== c.effector.at(-1) ||
          c.marker === c.relativeTo
        )
          throw Error('Choose a finger on the contacting hand and a distinct reference.');
      }
      if (c.offset !== undefined) {
        if (c.patch !== undefined) throw Error('Choose a material offset or a sole patch.');
        vector(c.offset, 'contact offset', 10);
      }
      if (c.target !== undefined) vector(c.target, 'target');
      if (c.relativeTo !== undefined) {
        body(c.relativeTo);
        if (c.relativeTo === c.effector || c.effector.startsWith('foot'))
          throw Error(
            'Use a distinct reference body for a hand contact. Feet use the moving floor.',
          );
      }
      if (c.effector.startsWith('foot')) {
        if (staircase && !c.target)
          throw Error('Give each plant a target on the floor or its tread.');
        if (
          c.target &&
          Math.abs(c.target[1] - surfaceAt(treads, floorY, c.target[0], c.target[2])) > 1e-6
        )
          throw Error(
            staircase
              ? 'Place the foot target on its actual tread or approach floor.'
              : 'Place the target contact point on floorY, not at the ankle.',
          );
      }
    }
  }
  const plungers = new Set<string>();
  for (const load of list(loads, 'loads', 64)) {
    fields(load, ['from', 'to', 'body', 'offset', 'forceN', 'torqueNm', 'envelope', 'spring']);
    span(load);
    if (load.envelope !== undefined && !['hold', 'pulse'].includes(load.envelope))
      throw Error('Use hold or pulse for the load envelope.');
    if (load.envelope === 'pulse' && load.from === load.to)
      throw Error('A force pulse needs a nonzero duration.');
    body(load.body);
    if (load.offset !== undefined) vector(load.offset, 'load offset', 10);
    vector(load.forceN, 'forceN', 1e7);
    if (load.torqueNm !== undefined) vector(load.torqueNm, 'torqueNm', 1e7);
    if (load.spring !== undefined) {
      fields(load.spring, ['cap', 'post', 'origin', 'travelM']);
      const { cap, post, origin, travelM } = load.spring;
      body(cap);
      body(post);
      const side = load.body.at(-1);
      if (
        !/^index_03_[lr]$/.test(load.body) ||
        cap !== 'prop:press_cap_' + side ||
        post !== 'prop:press_post_' + side ||
        plungers.has(cap)
      )
        throw Error('Each spring requires a distinct matching panel and index finger.');
      plungers.add(cap);
      vector(origin, 'spring origin');
      range(origin[1] - floorY, 'panel height', 0.25, 3);
      range(travelM, 'spring travel in metres', 0.001, 0.025);
      const force = Math.hypot(...load.forceN);
      if (
        load.envelope ||
        load.torqueNm ||
        load.from === load.to ||
        force < 0.01 ||
        force > 300 + 1e-6 ||
        Math.abs(load.forceN[1]) > 1e-8
      )
        throw Error('Use a horizontal spring reaction with no other envelope or torque.');
      if (
        !contacts?.some(
          (c) =>
            c.marker === load.body &&
            c.relativeTo === cap &&
            c.from === load.from &&
            c.to === load.to &&
            c.target?.every((x) => x === 0) &&
            c.offset?.every((x, i) => x === load.offset?.[i]),
        )
      )
        throw Error('The spring needs a matching fingertip contact on the face of its cap.');
    }
  }
  for (const item of list(payloads, 'payloads', 32)) {
    fields(item, ['body', 'offset', 'massKg', 'box']);
    body(item.body);
    if (item.offset !== undefined) vector(item.offset, 'payload offset', 10);
    range(item.massKg, 'payload mass', 0.001, 10000);
    if (item.box !== undefined) {
      fields(item.box, ['sizeM', 'rotation', 'prop', 'handle']);
      const { sizeM, rotation, prop } = item.box;
      vector(sizeM, 'box dimensions', 10);
      if (sizeM.some((x) => x <= 0)) throw Error('Payload dimensions must be positive.');
      if (
        rotation !== undefined &&
        (!validArray(rotation, 4, 1.00001) || Math.abs(Math.hypot(...rotation) - 1) > 1e-5)
      )
        throw Error('Use a unit quaternion in x, y, z, w order for box rotation.');
      if (item.box.handle !== undefined) {
        const h = item.box.handle;
        fields(h, ['center', 'spanM', 'radiusM']);
        vector(h.center, 'handle centre', 10);
        range(h.spanM, 'handle span', 0.02, 2);
        range(h.radiusM, 'handle radius', 0.002, 0.1);
        if (!/^hand_[lr]$/.test(item.body)) throw Error('Mount a carrying handle on a hand bone.');
      }
      if (prop !== undefined) {
        body(prop);
        if (!prop.startsWith('prop:') || prop === item.body || !sampler.rig.bones.has(item.body))
          throw Error('Assign the load to a bone and bind the matching box to a project prop.');
      }
    }
  }
  if (door !== undefined) {
    fields(door, [
      'side',
      'hinge',
      'widthM',
      'handleHeightM',
      'massKg',
      'openDeg',
      'latchDeg',
      'dampingPerS',
      'touch',
      'unlock',
      'release',
    ]);
    for (const id of Object.values(doorIds)) body(id);
    vector(door.hinge, 'door hinge');
    if (Math.abs(door.hinge[1] - floorY) > 1e-6 || !sides.includes(door.side))
      throw Error('Use a floor-mounted hinge and hand l or r.');
    for (const name of [
      'widthM',
      'handleHeightM',
      'massKg',
      'openDeg',
      'latchDeg',
      'dampingPerS',
    ] as const) {
      const [lo, hi] = doorRanges[name];
      range(door[name], 'door ' + name, lo, hi);
    }
    span({ from: door.touch, to: door.release });
    if (
      !Number.isInteger(door.unlock) ||
      door.touch < 1 ||
      door.unlock - door.touch < 2 ||
      door.release - door.unlock < 3
    )
      throw Error('Order the reach, unlatch and release on separate frames.');
    const contact = contacts?.find(
      (c) =>
        c.effector === 'hand_' + door.side &&
        c.relativeTo === doorIds.handle &&
        c.from === door.touch &&
        c.to === door.release,
    );
    const grip = leverGrip(door.side).grip.toArray();
    if (
      !contact?.offset ||
      !contact.target ||
      contact.marker ||
      contact.target.some((x) => x !== 0) ||
      contact.offset.some((x, i) => Math.abs(x - grip[i]) > 1e-6) ||
      groundVelocity.some((x) => x !== 0)
    )
      throw Error('The door needs a matching material grip on the moving lever.');
  }
  const obstacleNames = new Set(treads.map((q) => q.name));
  const obstacleProps = new Set<string>();
  for (const o of list(obstacles, 'obstacles', 64)) {
    if (!o || typeof o !== 'object') throw Error('Expected an obstacle.');
    if (
      typeof o.name !== 'string' ||
      !o.name.trim() ||
      o.name.length > 80 ||
      obstacleNames.has(o.name)
    )
      throw Error('Use distinct, nonempty obstacle names.');
    obstacleNames.add(o.name);
    if ('radius' in o) {
      fields(o, ['name', 'center', 'radius']);
      vector(o.center, 'sphere center');
      range(o.radius, 'radius', 0.0001, 1000);
    } else {
      fields(o, ['name', 'min', 'max', 'marginM', 'prop']);
      if (o.prop !== undefined) {
        body(o.prop);
        if (!o.prop.startsWith('prop:') || obstacleProps.has(o.prop))
          throw Error('Use a separate prop control for each obstacle.');
        obstacleProps.add(o.prop);
      }
      vector(o.min, 'box minimum');
      vector(o.max, 'box maximum');
      if (o.min.some((v, i) => v >= o.max[i])) throw Error('Box minimum must be below maximum.');
      if (o.marginM !== undefined) {
        range(o.marginM, 'obstacle sole clearance', 0, 1);
        if (o.min[1] > floorY + 1e-7 || o.max[1] <= floorY)
          throw Error('Use marginM on a box rising from the ground.');
      }
    }
  }
  if (soleProfile !== 'flat' && soleProfile !== 'contour')
    throw Error('Use flat or contour for soleProfile.');
  if (soles !== undefined) {
    if (soleProfile === 'contour') throw Error('Choose a shoe contour or custom soles.');
    fields(soles, ['l', 'r']);
    for (const side of sides) {
      const points = list(soles[side], 'sole points', 512);
      for (const v of points) vector(v, 'sole point', 5);
      if (
        points.length < 4 ||
        new Set(points.map((v) => v[0])).size < 2 ||
        new Set(points.map((v) => v[2])).size < 2
      )
        throw Error('Supply a shoe hull spanning both width and length.');
    }
  }
  return {
    trunk,
    air: { densityKgM3, dragAreaM2, windMps, ...(air.windKeys ? { windKeys: air.windKeys } : {}) },
    spine: { frequencyScale, dampingRatio, flexionScale, twistScale },
    massKg,
    gravityMps2,
    floorY,
    friction,
    groundVelocity,
    substeps,
    dynamicsStep,
    selfCollision,
    contacts,
    loads,
    payloads,
    obstacles: treads.length ? [...obstacles, ...treads] : obstacles,
    // Treads also supply the support elevation at each material point.
    staircase,
    treads,
    door,
    soleProfile,
    soles,
    maxMomentNm,
    tolerances: { ...defaults, ...tolerances },
    totalKg: payloads.reduce((m, p) => m + p.massKg, massKg),
  };
}
export type Settings = ReturnType<typeof physicalSettings>;

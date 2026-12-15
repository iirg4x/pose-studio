import { Box3, Matrix4, Vector3 } from 'three';
import { matrix, type ControlId, type Pose, type V3 } from '../core/model';
import { springReaction, type PressSample } from './springReaction';
import { inspectDoor, type DoorSample } from './doorContact';
import { stairMisalignment } from './actionProps';
import { surfaceAt } from './treads';
import { obstacleAlignment } from './soleCrossing';
import { groundBoxes, inspectSole, type PassageSample } from './shoePassages';
import { bodyState, type BodyState } from './centroidal';
import {
  boxDepth,
  capsuleGap,
  obstacleOverlap,
  payloadPose,
  propPlacement,
  type LoadBox,
} from './payloadBox';
import type { ContactPoints } from './contactForces';
import {
  hull,
  measureShoe,
  obstacleDistance,
  orientation,
  position,
  segmentDistance,
  shoeGeometry,
  type Shoes,
} from './contactGeometry';
import {
  envelope,
  sides,
  type Contact,
  type Effector,
  type Patch,
  type Settings,
  type Side,
} from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';

export interface Witness {
  effector: Effector;
  marker?: string;
  patch?: Patch;
  start: number;
  point: Vector3;
  target: Vector3;
  driftMm: number;
  gapMm: number;
  auto: boolean;
}

export interface Intersection {
  bone: string;
  other: string;
  depthMm: number;
}

export interface Observation extends BodyState {
  crossings?: PassageSample[];
  presses?: PressSample[];
  door?: DoorSample;
  footprints?: Record<Side, Box3>;
  obstacleProps?: { id: string; obstacle: string; errorMm: number }[];
  frame: number;
  boxes?: LoadBox[];
  support: Vector3[];
  supportBySide: ContactPoints;
  witnesses: Witness[];
  intersections: Intersection[];
  clearances: Record<Side, number>;
  root: Vector3;
  pelvis: Vector3;
  feet: Record<Side, Vector3>;
}

type Capsule = { id: string; a: Vector3; b: Vector3; radius: number; group: string };
function capsules(at: (name: string) => Vector3) {
  const list: Capsule[] = [];
  const size = at('thigh_l').distanceTo(at('calf_l')) / 0.4334;
  const add = (id: string, a: Vector3, b: Vector3, r: number, group: string) =>
    list.push({ id, a, b, radius: r * size, group });
  add('spine_03', at('pelvis'), at('spine_05'), 0.128, 'trunk');
  add('head', at('neck_01'), at('head').clone().lerp(at('neck_01'), -0.74), 0.089, 'head');
  for (const s of ['_l', '_r']) {
    const limb = (from: string, to: string, r: number, group: string, trim = 0) => {
      const a = at(from + s),
        b = at(to + s);
      add(from + s, a.clone().lerp(b, trim), b, r, group + s);
    };
    limb('upperarm', 'lowerarm', 0.043, 'arm', 0.16);
    limb('lowerarm', 'hand', 0.036, 'arm');
    limb('hand', 'middle_01', 0.036, 'arm');
    limb('thigh', 'calf', 0.069, 'leg', 0.12);
    limb('calf', 'foot', 0.042, 'leg');
    // Keep the capsule above the floor at rest. Shoe-floor checks use the sole hull.
    limb('foot', 'ball', 0.044, 'leg');
  }
  return list;
}

function collisions(
  at: (name: string) => Vector3,
  settings: Settings,
  boxes: LoadBox[],
  doorClearance?: (a: Vector3, b: Vector3, radius: number, bone: string) => number,
) {
  const list = capsules(at),
    hits: Intersection[] = [];
  const hit = (bone: string, other: string, depth: number) => {
    if (depth > 0) hits.push({ bone, other, depthMm: depth * 1000 });
  };
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (doorClearance) hit(a.id, 'obstacle:door', -doorClearance(a.a, a.b, a.radius, a.id));
    if (!a.id.startsWith('foot_'))
      hit(a.id, 'floor', settings.floorY + a.radius - Math.min(a.a.y, a.b.y));
    for (const o of settings.obstacles) {
      // A foot capsule extends below a rolled sole. The per-tread convex
      // shoe test evaluates the actual surface, including a lifted toe.
      if (a.id.startsWith('foot_') && 'min' in o && settings.treads.includes(o)) continue;
      hit(a.id, 'obstacle:' + o.name, a.radius - obstacleDistance(a.a, a.b, o));
    }
    if (!settings.selfCollision) continue;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      // Adjacent segments share tissue at the joint.
      if (
        a.group === b.group ||
        (a.group === 'trunk' && (b.group === 'head' || b.id.startsWith('thigh_')))
      )
        continue;
      hit(a.id, b.id, a.radius + b.radius - segmentDistance(a.a, a.b, b.a, b.b));
    }
  }
  for (const [index, box] of boxes.entries()) {
    const name = box.prop ?? 'payload:' + index;
    hit(name, 'floor', settings.floorY - box.bottom);
    for (const o of settings.obstacles) hit(name, 'obstacle:' + o.name, obstacleOverlap(box, o));
    if (settings.selfCollision) {
      for (const part of list) {
        if (part.id !== box.body) hit(part.id, name, part.radius - capsuleGap(box, part.a, part.b));
      }
      for (let j = 0; j < index; j++)
        hit(name, boxes[j].prop ?? 'payload:' + j, boxDepth(box, boxes[j]));
    }
  }
  return hits;
}

export function sampleShoes(sampler: PoseSampler, clip: Clip, settings: Settings): Shoes {
  sampler.rig.setMotionRig(clip.project.motionRig);
  return {
    l: shoeGeometry(sampler.rig, 'l', settings),
    r: shoeGeometry(sampler.rig, 'r', settings),
  };
}

type Reference = {
  start: number;
  declaration?: Contact;
  patch?: Patch;
  anchor: Vector3;
  heel?: Vector3;
  toe?: Vector3;
};

/** Evaluate material witnesses in an inertial frame, independently of the IK goal
 * tracks. Otherwise an unreachable or stretched limb could masquerade as a plant. */
export class Observer {
  private references = new Map<Effector, Reference>();
  readonly shoes: Shoes;
  private readonly ground: ReturnType<typeof groundBoxes>;
  private readonly door?: ReturnType<typeof inspectDoor>;
  constructor(
    private sampler: PoseSampler,
    private clip: Clip,
    private settings: Settings,
  ) {
    this.shoes = sampleShoes(sampler, clip, settings);
    this.ground = groundBoxes(settings);
    if (settings.door) this.door = inspectDoor(clip.project, settings.door, sampler.rig);
  }

  capture(
    frame: number,
    values: Record<ControlId, Pose>,
    geometry = true,
    rig = this.sampler.rig,
  ): Observation {
    const cfg = this.settings;
    const transform = (name: string): Matrix4 => {
      const bone = rig.bones.get(name);
      if (bone) return bone.matrixWorld;
      const v = values[name as ControlId];
      if (!v) throw Error('Unavailable object: ' + name);
      return matrix(v);
    };
    const cache = new Map<string, Vector3>();
    const at = (name: string) => {
      if (!cache.has(name)) cache.set(name, position(transform(name)));
      return cache.get(name)!;
    };
    const point = (name: string, offset?: V3) =>
      offset ? new Vector3(...offset).applyMatrix4(transform(name)) : at(name).clone();
    const presses: PressSample[] = [];
    const loads = cfg.loads.flatMap((l) => {
      const active = l.from <= frame && l.to >= frame;
      if (!active && (!geometry || !l.spring)) return [];
      const reaction = l.spring
        ? springReaction(this.clip.project, l, frame, cfg.floorY, transform, geometry)
        : undefined;
      if (reaction?.sample) presses.push(reaction.sample);
      if (!active) return [];
      const gain = reaction?.ratio ?? envelope(l, frame);
      return [
        {
          body: l.body,
          point: point(l.body, l.offset),
          force: new Vector3(...l.forceN).multiplyScalar(gain),
          torque: new Vector3(...(l.torqueNm ?? ([0, 0, 0] as V3))).multiplyScalar(gain),
        },
      ];
    });
    const door = this.door?.(frame, transform, geometry);
    if (door?.load) loads.push(door.load);
    const payloads = cfg.payloads.map((p) =>
      payloadPose(
        p,
        transform,
        geometry,
        p.box?.prop ? this.clip.project.props?.[p.box.prop as ControlId] : undefined,
      ),
    );
    const boxes = payloads.flatMap((p) => (p.box ? [p.box] : []));
    const body = bodyState(cfg, at, payloads, loads, (id) =>
      orientation(transform(id))
        .multiply(orientation(rig.rest.get(id)!.world).invert())
        .normalize(),
    );
    const witnesses: Witness[] = [],
      supportBySide: ContactPoints = { l: [], r: [] },
      clearances = { l: 0, r: 0 };
    const crossings: PassageSample[] = [];
    const footprints =
      geometry && this.ground.length ? { l: new Box3(), r: new Box3() } : undefined;
    const obstacleProps = geometry
      ? cfg.obstacles.flatMap((o) => {
          if (!('min' in o) || !o.prop) return [];
          const a = this.clip.project.props![o.prop as ControlId]!;
          const world = transform(o.prop).clone().multiply(propPlacement(a));
          return [{ id: o.prop, obstacle: o.name, errorMm: 1000 * obstacleAlignment(o, world) }];
        })
      : [];
    if (geometry && cfg.staircase) {
      const id = cfg.staircase.prop;
      const world = transform(id).clone().multiply(propPlacement(this.clip.project.props![id]!));
      obstacleProps.push({
        id,
        obstacle: 'stairs',
        errorMm: stairMisalignment(cfg.staircase, cfg.floorY, world),
      });
    }
    const active = new Set<Effector>();
    const activeContacts = cfg.contacts?.filter((c) => c.from <= frame && c.to >= frame);
    for (const side of sides) {
      const support = supportBySide[side];
      const foot: Effector = ('foot_' + side) as Effector;
      const plant = activeContacts?.find((c) => c.effector === foot);
      const level = cfg.staircase && plant?.target ? plant.target[1] : cfg.floorY;
      const shoe = measureShoe(rig, side, this.shoes[side], level);
      clearances[side] = (shoe.min - level) * 1000;
      if (footprints) {
        footprints[side].setFromPoints(shoe.points);
        crossings.push(...inspectSole(shoe.points, side, this.ground, cfg));
      }
      for (const effector of [foot, ('hand_' + side) as Effector]) {
        const isFoot = effector === foot;
        const c = activeContacts?.find((c) => c.effector === effector);
        if (
          !c &&
          (cfg.contacts !== undefined || !isFoot || clearances[side] > cfg.tolerances.gapMm)
        )
          continue;
        const rolling: Patch =
          Math.abs(shoe.toe.y - shoe.heel.y) < 0.0001
            ? 'sole'
            : shoe.toe.y < shoe.heel.y
              ? 'toe'
              : 'heel';
        const patch: Patch | undefined =
          isFoot && !c?.offset
            ? c?.patch === 'roll'
              ? rolling
              : (c?.patch ?? (c ? 'sole' : (shoe.patch as Patch)))
            : undefined;
        const actual = patch ? shoe[patch] : point(c?.marker ?? effector, c?.offset);
        const reference = c?.relativeTo ? transform(c.relativeTo) : undefined;
        let ref = this.references.get(effector);
        if (!ref || ref.declaration !== c || ref.patch !== patch) {
          const anchor = c?.target ? new Vector3(...c.target) : actual.clone();
          if (c?.patch === 'roll' && patch) {
            const bind = this.shoes[side];
            const pivot = bind[patch]
              .clone()
              .sub(bind.sole)
              .applyQuaternion(bind.rest)
              .applyAxisAngle(new Vector3(0, 1, 0), ((c.yawDeg ?? 0) * Math.PI) / 180);
            anchor.add(pivot);
          }
          if (!c?.target && reference) anchor.applyMatrix4(reference.clone().invert());
          if (isFoot) anchor.y = level;
          ref = { start: frame, declaration: c, patch, anchor };
          if (patch === 'sole') {
            ref.heel = shoe.heel.clone().sub(actual);
            ref.toe = shoe.toe.clone().sub(actual);
          }
          this.references.set(effector, ref);
        }
        active.add(effector);
        const target = ref.anchor.clone();
        if (reference) target.applyMatrix4(reference);
        if (isFoot)
          target.addScaledVector(
            new Vector3(...cfg.groundVelocity),
            (frame - (c?.from ?? ref.start)) / this.clip.project.fps,
          );
        const delta = actual.clone().sub(target);
        let driftMm = 1000 * (isFoot ? Math.hypot(delta.x, delta.z) : delta.length());
        if (ref.heel && ref.toe) {
          for (const name of ['heel', 'toe'] as const) {
            const d = shoe[name].clone().sub(target).sub(ref[name]!);
            driftMm = Math.max(driftMm, 1000 * Math.hypot(d.x, d.z));
          }
        }
        const gapMm = isFoot ? 1000 * Math.abs(delta.y) : 0;
        witnesses.push({
          effector,
          ...(c?.marker ? { marker: c.marker } : {}),
          patch,
          start: ref.start,
          point: actual,
          target,
          driftMm,
          gapMm,
          auto: !c,
        });
        if (
          isFoot &&
          gapMm <= cfg.tolerances.gapMm + 1e-5 &&
          clearances[side] <= cfg.tolerances.gapMm + 1e-5
        ) {
          if (c?.offset) support.push(actual.clone().setY(level));
          else if (patch === 'heel' || patch === 'toe') {
            const near =
              this.shoes[side].contour && c?.patch === 'roll'
                ? shoe.polygon
                : shoe.polygon.filter((p) => Math.hypot(p.x - actual.x, p.z - actual.z) < 0.082);
            if (near.length) support.push(...near);
            else support.push(actual.clone().setY(level));
          } else support.push(...shoe.polygon);
          if (cfg.staircase) {
            // Never let an overhanging section carry weight in midair.
            for (let k = support.length - 1; k >= 0; k--) {
              const pt = support[k];
              if (Math.abs(surfaceAt(cfg.treads, cfg.floorY, pt.x, pt.z) - pt.y) > 1e-6)
                support.splice(k, 1);
            }
          }
        }
      }
    }
    for (const id of this.references.keys()) if (!active.has(id)) this.references.delete(id);
    const levels = cfg.staircase
      ? sides.flatMap((side) => (supportBySide[side].length ? [supportBySide[side][0].y] : []))
      : [];
    return {
      ...body,
      ...(levels.length ? { supportY: levels.reduce((a, b) => a + b, 0) / levels.length } : {}),
      frame,
      witnesses,
      supportBySide,
      support: hull([...supportBySide.l, ...supportBySide.r]),
      clearances,
      ...(boxes.length ? { boxes } : {}),
      ...(crossings.length ? { crossings } : {}),
      ...(presses.length ? { presses } : {}),
      ...(door?.sample ? { door: door.sample } : {}),
      ...(footprints ? { footprints } : {}),
      ...(obstacleProps.length ? { obstacleProps } : {}),
      intersections: geometry ? collisions(at, cfg, boxes, door?.clearance) : [],
      root: at('root'),
      pelvis: at('pelvis'),
      feet: { l: at('foot_l'), r: at('foot_r') },
    };
  }
  read(frame: number, geometry = true) {
    return this.capture(frame, this.sampler.solve(this.clip, frame), geometry);
  }
}

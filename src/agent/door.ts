import { Euler, MathUtils, Quaternion } from 'three';
import { sample, type ControlId, type V3 } from '../core/model';
import { extensionDeg, leverGrip, leverWrap } from './leverGrip';
import { orientation } from './contactGeometry';
import { mountDoor } from './doorAsset';
import { doorIds, doorMotion, doorRanges, edgeSign, leverGripBasis, type Door } from './doorMotion';
import { followGrip } from './followGrip';
import { overground } from './overground';
import { physicalSettings, range, sides, type Contact } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { smoothBodyTracks } from './spline';
import { supportForEdit } from './strideBalance';
import { bake, smooth, type Write } from './worldTracks';

export type DoorOptions = Partial<
  Pick<
    Door,
    'side' | 'widthM' | 'massKg' | 'handleHeightM' | 'latchDeg' | 'openDeg' | 'dampingPerS'
  >
>;
const { degToRad, clamp } = MathUtils;
const gate = (x: number) => smooth(clamp(x, 0, 1));

// Look at the lever before reaching, rotate the shoulder into the
// push, then look up into the opening before the first foot lands.
function attend(sampler: PoseSampler, clip: Clip, door: Door, from: number, to: number, s: number) {
  const { touch, unlock, release } = door;
  const sign = edgeSign(door.side);
  const edits: Write[] = [];
  const p = clip.project;
  const chain = [
    ['spine_01', 'spine_01', 0.12],
    ['spine_02', 'spine_02', 0.19],
    ['chest', 'spine_03', 0.25],
    ['spine_04', 'spine_04', 0.25],
    ['spine_05', 'spine_05', 0.19],
    ['neck_01', 'neck_01', 0.35],
    ['neck_02', 'neck_02', 0.32],
    ['head', 'head', 0.33],
  ] as const;
  for (const [j, [id, bone, share]] of chain.entries()) {
    const bind = orientation(sampler.rig.rest.get(bone)!.world);
    for (let i = 0; i <= to * s; i++) {
      const f = i / s;
      const watch =
        gate(f / (touch * 0.7)) * (1 - gate((f - unlock + 0.045 * p.fps) / (0.49 * p.fps)));
      const lean =
        gate((f - from) / (unlock - from)) *
        (1 - gate((f - release + 0.03 * p.fps) / (to - release)));
      const torque = gate((f - from) / (touch - from)) * (1 - gate((f - release) / (to - release)));
      const extend =
        gate((f - unlock) / (release - unlock)) * (1 - gate((f - release) / (to - release)));
      const tilt = 5.4 * lean + 3.4 * extend;
      const yaw = -sign * (6 * torque + 4 * extend);
      const bank = -sign * 1.45 * lean;
      const delta: V3 =
        j < 5 ? [tilt, yaw, bank] : [21 * watch - tilt, sign * 18 * watch - yaw, -bank];
      const [x, y, z] = delta.map((deg) => degToRad(deg * share));
      const swing = new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ'));
      const q = new Quaternion(...sample(p.tracks[id], f).q)
        .multiply(bind.clone().invert())
        .multiply(swing)
        .multiply(bind)
        .normalize();
      edits.push({ id, frame: f, patch: { q: q.toArray() } });
    }
  }
  // Delay the free arm's first forward swing until the moving panel
  // has cleared the knuckles. Keep the shoulder, elbow and wrist
  // rhythms, so this motion rejoins the ongoing stride.
  const free = door.side === 'l' ? 'r' : 'l';
  const id = free === 'l' ? 'upperarm_l' : 'upperarm_r';
  const bind = orientation(sampler.rig.rest.get(id)!.world);
  const length = to - release;
  for (let i = release * s; i <= Math.min(p.end, release + 2 * length) * s; i++) {
    const f = i / s;
    const u = (f - release) / length;
    const retreat = gate(u / 0.72) * (1 - gate((u - 0.82) / 0.77));
    const swing = new Quaternion().setFromEuler(new Euler(degToRad(7.8 * retreat), 0, 0));
    const q = new Quaternion(...sample(p.tracks[id], f).q)
      .multiply(bind.clone().invert())
      .multiply(swing)
      .multiply(bind)
      .normalize();
    edits.push({ id, frame: f, patch: { q: q.toArray() } });
  }
  const changed = bake(p, edits, s === 1 ? 'bezier' : 'linear', s);
  smoothBodyTracks(p, changed, false, s);
  return changed;
}

export function openDoor(sampler: PoseSampler, clip: Clip, op: DoorOptions) {
  const p = clip.project;
  const { fps, end } = p,
    seconds = end / fps;
  const {
    side = 'r',
    massKg = 17,
    widthM = 0.95,
    handleHeightM = 1.085,
    openDeg = 84,
    latchDeg = 22,
    dampingPerS = 0.8,
  } = op;
  if (!sides.includes(side) || fps < doorRanges.minimumFps || seconds < 3.95 || seconds > 5.6)
    throw Error(
      'For a push-through take choose hand l or r, at least 24 fps and 3.95 to 5.6 seconds.',
    );
  const floor = p.physicalModel?.floorY ?? 0;
  const measurements = { massKg, widthM, handleHeightM, openDeg, latchDeg, dampingPerS };
  for (const k of Object.keys(measurements) as (keyof typeof measurements)[]) {
    const [lo, hi] = doorRanges[k];
    range(measurements[k], 'door ' + k, lo, hi);
  }
  const sign = edgeSign(side);
  // Leave the working arm room on the side of the latch as the
  // opposite shoulder passes the protruding lever and swinging edge.
  const corridor =
    widthM -
    0.4 -
    (widthM - 0.17) * Math.cos(degToRad(openDeg)) -
    0.112 * Math.sin(degToRad(openDeg));
  const turnDeg = sign * clamp(9 + 95 * (0.356 - corridor), 4, 23);
  const lead = side === 'l' ? 'r' : 'l';
  const walk = overground(sampler, clip, {
    drive: 'overground',
    steps: 4,
    lead,
    distance: 1.53,
    turn: { yawDeg: turnDeg, fromM: 0.32, toM: 1.03 },
    rhythm: {
      seed: 31,
      variation: 0.3,
      transfer: 1,
      footRoll: 1,
      stanceFit: 1,
      footPlacement: 1,
      trunkFollow: 1,
      wristTravelM: 0.3,
    },
    rest: { beforeSeconds: 0.164 * seconds, afterSeconds: 0.086 * seconds, staggerM: 0.115 },
  });
  const first = walk.steps[0];
  const from = Math.max(1, Math.round(end * 0.034));
  const release = Math.round(first.lift + 0.64 * (first.land - first.lift));
  const to = release + Math.round(0.161 * end);
  const unlock = release - Math.round(0.106 * end);
  const door: Door = {
    side,
    ...measurements,
    hinge: [-sign * (widthM - 0.4), floor, 0.5],
    touch: unlock - Math.round(0.062 * end),
    unlock,
    release,
  };
  // Reserve working reach for the follow-through. This envelope is
  // calibrated to the authoring skeleton and its fixed starting mark.
  // Lower handles use up more arm length in the vertical direction.
  // Keep the release aligned with the step. For a wider, more damped
  // swing, depress the latch later and solve a shorter push pulse.
  const reachZ = 0.754 + 0.6 * (handleHeightM - 1.085);
  let law = doorMotion(door, fps);
  while (law.sample(release).center.z > reachZ && release - door.unlock > Math.ceil(0.3 * fps)) {
    door.unlock++;
    door.touch++;
    law = doorMotion(door, fps);
  }
  const { touch } = door;
  const current = p.physicalModel!;
  const grid = Math.max(2, current.substeps ?? 2);
  const refit = supportForEdit(sampler, clip, true, { from, to })!;
  if (law.stopFrame > p.end) throw Error('Allow more time for the released door to settle.');
  mountDoor(p, door, grid);
  const palm = leverGrip(side);
  const contact: Contact = {
    effector: side === 'l' ? 'hand_l' : 'hand_r',
    from: touch,
    to: release,
    relativeTo: doorIds.handle,
    offset: palm.grip.toArray(),
    target: [0, 0, 0],
  };
  p.physicalModel = {
    ...current,
    door,
    contacts: [...current.contacts!, contact].sort((a, b) => a.from - b.from),
  };
  const cfg = physicalSettings(sampler, clip, p.physicalModel);
  // The support solve represents half-frame twists with cubic handles.
  // At higher rates it retains actual keys on the finer grid.
  const spine = attend(sampler, clip, door, from, to, grid === 2 ? 1 : grid);
  const basis = leverGripBasis(side, extensionDeg).multiply(palm.q.clone().invert());
  // Get halfway above the departing bar before it travels another
  // palm length. A faster leaf leaves less time to uncurl and clear it.
  const clearTime = Math.min(0.194, 0.34 / law.releaseHandleMps);
  function target(f: number) {
    const dt = Math.max(0, (f - release) / fps);
    // Follow the initial tangent of the departing lever, then let the
    // arm fold and rejoin the walking rhythm. No snap at release.
    const state = law.sample(dt > 0 ? release + fps * 0.101 * Math.tanh(dt / 0.101) : f);
    const center = state.center;
    // Come over the bar from the near side. Keep an opening between
    // the index finger and thumb until the palm has nearly settled.
    const reach = (f - from) / (touch - from);
    const ready = 1 - gate((reach - 0.55) / 0.45);
    center.y += 0.083 * ready + 0.08 * gate(dt / clearTime);
    center.z -= 0.04 * ready + 0.154 * (1 - gate((reach - 0.264) / 0.463));
    center.z += 0.37 * gate((dt - 0.125) / 0.78);
    center.y -= 0.195 * gate((dt - 0.15) / 0.32);
    return { center, world: state.lever.multiply(basis) };
  }
  const hand = followGrip(
    sampler,
    clip,
    {
      side,
      from,
      touch,
      release,
      to,
      target,
      offset: palm.grip,
      grip: leverWrap,
      protractDeg: 14,
      elbowOut: 0.64,
    },
    cfg,
    refit,
  );
  const controls = [...new Set<ControlId>([...walk.controls, ...spine, ...Object.values(doorIds)])];
  return {
    drive: 'door-v1',
    side,
    turnDeg,
    from,
    to,
    door,
    contact,
    hand,
    steps: walk.steps,
    travel: walk.travel,
    controls,
  };
}

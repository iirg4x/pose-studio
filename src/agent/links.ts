import { MathUtils, Quaternion, Vector3 } from 'three';
import { putPose } from '../rig/edits';
import { samplePose } from '../rig/physics';
import type { RigDocument } from '../rig/rigProject';
import type { Joint, LinkLimit, Vec3 } from '../rig/types';
import { tolerance } from './physics';

const edge = (a: Vec3, b: Vec3) => new Vector3(...b).sub(new Vector3(...a));
const degrees = (a: Vector3, b: Vector3) => MathUtils.radToDeg(a.angleTo(b));
const round = (n: number) => Number(n.toFixed(6));

function sideOf(name: string) {
  if (/left|(?:^|[._ -])l(?:$|[._ -])/i.test(name)) return 'left';
  if (/right|(?:^|[._ -])r(?:$|[._ -])/i.test(name)) return 'right';
  return 'center';
}

/** A .poserig bone runs from a parent pivot to its child index. Positions
 * determine swing and length. Roll about the segment is unobservable. */
export function linkLimits(joints: Joint[]) {
  return joints.slice(1).map(({ name, parent, position, motionLimit }, i) => {
    const pivot = joints[parent],
      joint = pivot.name;
    const knee = /knee|calf|shin/i.test(joint);
    const hinge = pivot.parent >= 0 && (knee || /elbow|lowerarm|forearm/i.test(joint));
    const maxSwingDeg = hinge
      ? 170
      : /spine|chest|neck/i.test(joint)
        ? 55
        : /wrist|ankle|finger|thumb|toe/i.test(joint)
          ? 95
          : /shoulder|hip/i.test(joint)
            ? 155
            : 120;
    const limit: LinkLimit = { enabled: true, maxSwingDeg, maxLengthChangePct: 5 };
    const rest = edge(pivot.position, position);
    if (hinge)
      limit.maxBendDeg = Math.max(
        knee ? 145 : 150,
        degrees(edge(joints[pivot.parent].position, pivot.position), rest),
      );
    const side = sideOf(joint);
    return {
      id: i + 1,
      bone: name,
      joint,
      jointIndex: parent,
      side: side === 'center' ? sideOf(name) : side,
      limit: { ...limit, ...motionLimit },
      rest,
    };
  });
}

type Links = ReturnType<typeof linkLimits>;
type Problem = {
  kind: 'link';
  id: number;
  bone: string;
  joint: string;
  jointIndex: number;
  side: string;
  frame: number;
  rule: string;
  measuredDeg: number | null;
  limitDeg: number | null;
  excessDeg: number | null;
  measuredPct?: number;
  limitPct?: number;
};

function clampDirection(direction: Vector3, axis: Vector3, max: number) {
  const angle = degrees(direction, axis);
  if (angle <= max + tolerance) return direction;
  return direction
    .applyQuaternion(
      new Quaternion().slerp(new Quaternion().setFromUnitVectors(direction, axis), 1 - max / angle),
    )
    .normalize();
}

/** Carry a parent's rotation to its children. During a repair use the same
 * rotation on all downstream links so an isolated correction keeps their shape.
 * A branch containing a pin is never moved by an automatic repair. */
function inspect(links: Links, positions: Vec3[], frame: number, repair?: Set<number>) {
  const failures: Problem[] = [],
    changes: number[] = [];
  const metrics: {
    id: number;
    swingDeg: number | null;
    bendDeg: number | null;
    lengthChangePct: number;
  }[] = [];
  const basis = [new Quaternion()],
    transport = [new Quaternion()];
  const output: Vec3[] = [positions[0]];
  for (const { id, bone, joint, jointIndex: parent, side, limit, rest } of links) {
    const base = rest.clone().normalize().applyQuaternion(basis[parent]);
    const original = edge(positions[parent], positions[id]);
    let length = original.length();
    const collapsed = length < rest.length() * 1e-10;
    const change = Math.abs(length / rest.length() - 1) * 100;
    const current = collapsed
      ? base.clone()
      : original.normalize().applyQuaternion(transport[parent]);
    const incoming =
      parent > 0 ? edge(output[links[parent - 1].jointIndex], output[parent]).normalize() : null;
    const swing = collapsed ? null : degrees(base, current);
    const bend = collapsed || !incoming?.lengthSq() ? null : degrees(incoming, current);
    metrics.push({
      id,
      swingDeg: swing === null ? null : round(swing),
      bendDeg: bend === null ? null : round(bend),
      lengthChangePct: round(change),
    });
    const at = { kind: 'link' as const, id, bone, joint, jointIndex: parent, side, frame };
    const count = failures.length;
    const check = (rule: string, value: number | null, bound?: number) => {
      if (limit.enabled && bound !== undefined && value !== null && value > bound + tolerance)
        failures.push({
          ...at,
          rule,
          measuredDeg: round(value),
          limitDeg: bound,
          excessDeg: round(value - bound),
        });
    };
    check('maxSwingDeg', swing, limit.maxSwingDeg);
    check('maxBendDeg', bend, limit.maxBendDeg);
    if (limit.enabled && (collapsed || change > limit.maxLengthChangePct + tolerance))
      failures.push({
        ...at,
        rule: collapsed ? 'unmeasurable' : 'maxLengthChangePct',
        measuredDeg: null,
        limitDeg: null,
        excessDeg: null,
        measuredPct: round(change),
        limitPct: limit.maxLengthChangePct,
      });
    const desired = current.clone();
    const problem = failures.length > count;
    if (problem && repair && !repair.has(id)) {
      const resize = collapsed || change > limit.maxLengthChangePct + tolerance;
      if (resize) length = rest.length();
      const hasBend = !!incoming?.lengthSq() && limit.maxBendDeg !== undefined;
      // If the cones do not overlap, report the conflict without moving the
      // pivot back and forth on successive passes.
      if (
        !hasBend ||
        degrees(base, incoming!) <= limit.maxSwingDeg + limit.maxBendDeg! + tolerance
      ) {
        clampDirection(desired, base, limit.maxSwingDeg);
        if (incoming?.lengthSq() && limit.maxBendDeg !== undefined) {
          clampDirection(desired, incoming, limit.maxBendDeg);
          if (degrees(base, desired) > limit.maxSwingDeg + tolerance)
            clampDirection(desired.copy(base), incoming, limit.maxBendDeg);
        }
      }
      if (resize || desired.distanceToSquared(current) > 1e-16) changes.push(id);
    }
    basis[id] = new Quaternion()
      .setFromUnitVectors(base, desired)
      .multiply(basis[parent])
      .normalize();
    transport[id] = new Quaternion()
      .setFromUnitVectors(current, desired)
      .multiply(transport[parent])
      .normalize();
    // Exact coordinates matter on untouched branches and pinned contacts.
    output[id] =
      !repair || (output[parent] === positions[parent] && !changes.includes(id))
        ? positions[id]
        : desired
            .multiplyScalar(length)
            .add(new Vector3(...output[parent]))
            .toArray();
  }
  return { failures, metrics, positions: output, changes };
}

export function readLinks(doc: RigDocument, links: Links, frame: number) {
  const positions = samplePose(doc.joints, doc.keys, frame);
  return { frame, positions, bones: inspect(links, positions, frame).metrics };
}

export function validateLinks(doc: RigDocument, links: Links, frame?: number) {
  const start = frame ?? 0,
    end = frame ?? doc.end;
  const failures: Problem[] = [];
  for (let f = start; f <= end; f++)
    failures.push(...inspect(links, samplePose(doc.joints, doc.keys, f), f).failures);
  return {
    ok: failures.length === 0,
    scope: frame === undefined ? 'clip' : 'pose',
    start,
    end,
    framesChecked: end - start + 1,
    bonesChecked: links.filter((l) => l.limit.enabled).length,
    failures,
  };
}

export function fixLinks(doc: RigDocument, links: Links, frame?: number) {
  const pinned = new Set(doc.pins);
  for (let i = doc.joints.length - 1; i > 0; i--)
    if (pinned.has(i)) pinned.add(doc.joints[i].parent);
  const before = validateLinks(doc, links, frame);
  const changes: { id: number; frame: number }[] = [];
  let after = before;
  for (let pass = frame === undefined ? 0 : 1; pass <= 3 && !after.ok; pass++) {
    const count = changes.length;
    for (const at of new Set(after.failures.map((f) => f.frame))) {
      if (!pass && !doc.keys.some((k) => k.frame === at)) continue;
      const result = inspect(links, samplePose(doc.joints, doc.keys, at), at, pinned);
      if (!result.changes.length) continue;
      doc.keys = putPose(doc, { frame: at, positions: result.positions }).keys;
      for (const id of result.changes) changes.push({ frame: at, id });
    }
    if (count !== changes.length) after = validateLinks(doc, links, frame);
    else if (pass) break;
  }
  const remaining = new Map(after.failures.map((f) => [f.id + ':' + f.frame, f]));
  const blocked = [...remaining.values()].map(({ id, frame }) => ({
    id,
    frame,
    reason: pinned.has(id)
      ? 'A pinned joint would move.'
      : 'The requested link limits could not be satisfied together.',
  }));
  return { ok: after.ok, before, changes, blocked, after };
}

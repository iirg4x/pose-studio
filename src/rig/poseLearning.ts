import { Matrix3, Vector3 } from 'three';
import { samplePose, solvePose } from './physics';
import type { Joint, PoseKey, Vec3 } from './types';

export interface PoseModel {
  sampleCount: number;
  pose(start: Vec3[], id: number, target: Vec3, pins: number[], strength: number): Vec3[];
  predict(frame: number, pins: number[], strength: number): Vec3[];
}

type Term = { key: PoseKey; coefficient: number };
const vector = (p: Vec3) => new Vector3(...p);
const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** Locally weighted ridge regression with an unpenalized intercept. The
 * same design matrix predicts all 3N joint coordinates. Multiplying
 * W X (X' W X + ridge I)^-1 by the requested input change gives one coefficient
 * per training pose. Centering cancels the intercept for relative edits. */
function fit(
  keys: PoseKey[],
  feature: (key: PoseKey) => Vector3,
  query: Vector3,
  change: Vector3,
): Term[] {
  const samples = keys
    .map((key) => {
      const x = feature(key);
      return { key, x, d2: x.distanceToSquared(query), weight: 0 };
    })
    .sort((a, b) => a.d2 - b.d2)
    .slice(0, 24);
  const bandwidth = samples[samples.length - 1].d2;
  if (!bandwidth) return [];
  const mean = new Vector3();
  let total = 0;
  for (const s of samples) {
    s.weight = Math.exp((-2 * s.d2) / bandwidth);
    mean.addScaledVector(s.x, s.weight);
    total += s.weight;
  }
  mean.multiplyScalar(1 / total);
  const covariance = new Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0);
  const a = covariance.elements;
  for (const { x, weight } of samples) {
    x.sub(mean);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        a[3 * i + j] += weight * x.getComponent(i) * x.getComponent(j);
      }
  }
  const variance = a[0] + a[4] + a[8];
  if (variance < 1e-12) return [];
  const ridge = variance * 0.015;
  a[0] += ridge;
  a[4] += ridge;
  a[8] += ridge;
  const direction = change.clone().applyMatrix3(covariance.invert());
  return samples.map(({ key, x, weight }) => ({ key, coefficient: weight * x.dot(direction) }));
}

/** Move in learned directions, rebuilding segments at bind length. Keep
 * the support paths for planted joints on the input pose. Dragging then
 * runs full-body IK, which may bend those paths around the fixed contacts. */
function deform(
  joints: Joint[],
  base: Vec3[],
  terms: Term[],
  pins: number[],
  strength: number,
  moveRoot: boolean,
) {
  // For a single non-root anchor, allow the body to move around it.
  // With several contacts preserve the support paths connecting them.
  const pivot = moveRoot && pins.length === 1 && pins[0] > 0 && joints[pins[0]] ? pins[0] : 0;
  const fixed = new Set<number>();
  for (const pin of pivot ? [] : pins) {
    for (let i = pin; joints[i] && !fixed.has(i); i = joints[i].parent) fixed.add(i);
  }
  // Limit extrapolation to just beyond one observed pose-to-pose change.
  const gain = terms.reduce((sum, t) => sum + Math.abs(t.coefficient), 0);
  const scale = clamp(strength) * Math.min(1, 2.4 / (gain || 1));
  const result: Vec3[] = [];
  for (const [i, { parent, position }] of joints.entries()) {
    if (fixed.has(i) || (parent < 0 && !moveRoot)) {
      result.push([...base[i]]);
      continue;
    }
    const edge = vector(base[i]);
    if (parent >= 0) edge.sub(vector(base[parent]));
    const delta = new Vector3();
    for (const { key, coefficient } of terms) {
      const p = key.positions[i],
        q = key.positions[parent];
      delta.x += coefficient * (p[0] - (q?.[0] ?? 0));
      delta.y += coefficient * (p[1] - (q?.[1] ?? 0));
      delta.z += coefficient * (p[2] - (q?.[2] ?? 0));
    }
    const next = edge.clone().addScaledVector(delta, scale);
    if (parent >= 0) {
      if (next.lengthSq() < 1e-14) next.copy(edge);
      const length = vector(position).distanceTo(vector(joints[parent].position));
      next.setLength(length).add(vector(result[parent]));
    }
    result.push(next.toArray());
  }
  if (pivot) {
    const offset = vector(base[pivot]).sub(vector(result[pivot]));
    for (const p of result) {
      p[0] += offset.x;
      p[1] += offset.y;
      p[2] += offset.z;
    }
    result[pivot] = [...base[pivot]];
  }
  return result;
}

/** Fit local time derivatives once per set of authored poses. Handle-based
 * fits are evaluated on demand so dragging does not require 3N separate
 * models or rebuilding a dense covariance matrix every pointer event. */
export function learnPoses(joints: Joint[], keys: PoseKey[]): PoseModel | null {
  if (
    !joints.length ||
    joints.some(({ parent }, i) => (i ? parent < 0 || parent >= i : parent !== -1))
  )
    return null;
  const ordered = keys
    .filter(
      (k) =>
        Number.isFinite(k.frame) &&
        k.positions.length === joints.length &&
        k.positions.every((p) => p.length === 3 && p.every(Number.isFinite)),
    )
    .sort((a, b) => a.frame - b.frame);
  const examples = ordered.filter((k, i) => k.frame !== ordered[i + 1]?.frame);
  if (
    examples.length < 2 ||
    !examples.some((k) =>
      k.positions.some((p, i) =>
        p.some((x, d) => Math.abs(x - examples[0].positions[i][d]) > 1e-8),
      ),
    )
  )
    return null;
  const time = (k: PoseKey) => new Vector3(k.frame, 0, 0);
  const velocities = examples.map((k, i) =>
    fit(examples.slice(Math.max(0, i - 3), i + 4), time, time(k), new Vector3(1, 0, 0)),
  );
  return {
    sampleCount: examples.length,
    pose(start, id, target, pins, strength) {
      const standard = () => solvePose(joints, start, id, target, pins);
      if (
        !start[id] ||
        start.length !== joints.length ||
        !target.every(Number.isFinite) ||
        !clamp(strength)
      )
        return standard();
      const change = vector(target).sub(vector(start[id]));
      if (change.lengthSq() < 1e-16) return standard();
      // Translation of a character across the stage must not be mistaken for
      // an arm, wing, or tail gesture. Only the root uses world-space features.
      const handle = (points: Vec3[]) =>
        id ? vector(points[id]).sub(vector(points[0])) : vector(points[id]);
      const query = handle(start).addScaledVector(change, 0.5);
      const terms = fit(examples, (k) => handle(k.positions), query, change);
      if (!terms.some(({ coefficient }) => Math.abs(coefficient) > 1e-10)) return standard();
      const seed = deform(
        joints,
        start,
        terms,
        pins.filter((p) => p !== id),
        strength,
        false,
      );
      seed[id] = [...start[id]];
      return solvePose(joints, seed, id, target, pins);
    },
    predict(frame, pins, strength) {
      const base = samplePose(joints, examples, frame);
      const right = examples.findIndex((k) => k.frame >= frame);
      if (!clamp(strength) || examples[right]?.frame === frame) return base;
      const terms: Term[] = [];
      function add(index: number, weight: number) {
        for (const { key, coefficient } of velocities[index])
          terms.push({ key, coefficient: weight * coefficient });
      }
      if (right > 0) {
        // Hermite velocity basis preserves both endpoints of the authored guide.
        const left = right - 1,
          span = examples[right].frame - examples[left].frame;
        const t = (frame - examples[left].frame) / span;
        add(left, span * t * (1 - t) ** 2);
        add(right, -span * (1 - t) * t * t);
      } else {
        // Ease into a bounded continuation beyond the available examples.
        const i = right === 0 ? 0 : examples.length - 1;
        const span = Math.abs(examples[i].frame - examples[i === 0 ? 1 : i - 1].frame);
        add(i, span * Math.tanh((frame - examples[i].frame) / span));
      }
      return deform(joints, base, terms, pins, strength, true);
    },
  };
}

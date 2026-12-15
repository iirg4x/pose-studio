import { MathUtils, Vector3 } from 'three';
import type { V3 } from '../core/model';
import type { Staging } from './bodyAuthoring';
import type { Settings } from './physicalModel';
import { jointResponse } from './physics';

const { lerp, degToRad, radToDeg } = MathUtils;

/** Reduced serial rotational dynamics. The lower back, mid back and shoulders
 * have separate motor goals, inertia, passive damping and acceleration from the
 * supporting segment. Targets are in degrees, integration is in SI and radians.
 * The drive is an animation controller, not calibrated muscle activation. */
export function articulate(poses: Staging[], cfg: Settings, fps: number, acc: Vector3[]) {
  if (poses.length !== acc.length) throw Error('Missing body drive.');
  const count = poses.length,
    sub = Math.max(1, Math.ceil(480 / fps)),
    dt = 1 / (sub * fps);
  const masses = [0.48, 0.44, 0.39, 0.32, 0.21],
    arm = [0.32, 0.29, 0.25, 0.2, 0.15];
  const natural = [5.6, 5.15, 4.7, 4.3, 3.9];
  const shape = [0.13, 0.2, 0.27, 0.23, 0.17];
  // A ground-reaction pulse creates a flexion moment. Rotation is
  // distributed over the lumbar and thoracic controls. Link lengths and
  // all bind translations remain unchanged, including during impact.
  const loading = jointResponse(
    acc.map((a) => MathUtils.clamp(a.y / (2 * cfg.gravityMps2), 0, 1.25)),
    fps,
    7.4,
    0.76,
  );
  const bow = [0.04, 0.32, 0.37, 0.21, 0.06];
  const curl = poses.map(
    (p, i) => cfg.spine.flexionScale * (17.5 * (p.curl ?? 0) + 5.3 * loading[i]),
  );
  const pelvis = poses.map((p) => [p.hipPitch ?? 0.36 * p.lean, p.hipYaw, p.hipBank] as V3);
  const back: V3[][] = poses.map(() => Array.from({ length: 5 }, () => [0, 0, 0] as V3));
  const world: V3[] = poses.map(() => [0, 0, 0]);
  for (const axis of [0, 1, 2]) {
    const points = poses.map((p, i) => [p.lean, p.yaw, p.bank][axis] - pelvis[i][axis]);
    const q = shape.map((s) => degToRad(points[0] * s)),
      v = q.map(() => 0);
    const velocities = pelvis.map(
      (_, i) =>
        ((pelvis[Math.min(i + 1, count - 1)][axis] - pelvis[Math.max(0, i - 1)][axis]) * fps) / 2,
    );
    const inertia = masses.map((f, j) => cfg.totalKg * f * arm[j] ** 2);
    const k = masses.map(
      (f, j) => 75 * f * arm[j] ** 2 * (Math.PI * 2 * natural[j] * cfg.spine.frequencyScale) ** 2,
    );
    const damping = k.map(
      (x, j) => 2 * cfg.spine.dampingRatio * (0.895 + j * 0.045) * Math.sqrt(x * inertia[j]),
    );
    for (let i = 0; i < count; i++) {
      const lo = Math.max(0, i - 1);
      const a = acc[i],
        b = acc[lo];
      for (let part = 1; i && part <= sub; part++) {
        const u = part / sub;
        const goal =
          degToRad(lerp(points[lo], points[i], u)) * (axis === 1 ? cfg.spine.twistScale : 1);
        const strainBend = axis === 0 ? degToRad(lerp(curl[lo], curl[i], u)) : 0;
        const x = lerp(b.x, a.x, u),
          y = lerp(b.y, a.y, u),
          z = lerp(b.z, a.z, u);
        const torqueAxis = axis === 0 ? 0.13 * y - z : axis === 2 ? x : 0;
        let base = degToRad((velocities[i] - velocities[lo]) * fps);
        for (let j = 0; j < 5; j++) {
          const muscle = k[j] * (goal * shape[j] + strainBend * bow[j] - q[j]) - damping[j] * v[j];
          const inertial = cfg.totalKg * masses[j] * arm[j] * torqueAxis - 0.43 * inertia[j] * base;
          const alpha = (muscle + inertial) / inertia[j];
          v[j] += alpha * dt;
          q[j] += v[j] * dt;
          base += alpha;
        }
      }
      for (let j = 0; j < 5; j++) back[i][j][axis] = radToDeg(q[j]);
      world[i][axis] = pelvis[i][axis] + radToDeg(q.reduce((a, b) => a + b, 0));
    }
  }
  // The head does not level itself completely during compression. Let
  // the neck flex with the ribs, then recover after the sternum rises.
  const gaze = [0, 1, 2].map((axis) =>
    jointResponse(
      world.map((m, i) => -m[axis] * (axis === 0 ? 1 - 0.43 * Math.min(1, curl[i] / 22) : 1)),
      fps,
      5.75,
      0.76,
    ),
  );
  for (let i = 0; i < count; i++) {
    const row = poses[i];
    row.hipPitch = pelvis[i][0];
    row.vertebrae = back[i];
    row.lean = world[i][0];
    row.yaw = world[i][1];
    row.bank = world[i][2];
    row.gaze = [gaze[0][i], gaze[1][i], gaze[2][i]];
  }
  for (const side of ['l', 'r'] as const) {
    // The forearm and wrist trail the driven shoulder, then settle separately.
    const arm = jointResponse(
      poses.map((p) => p.swing[side]),
      fps,
      4.6,
      0.74,
    );
    const elbow = jointResponse(
      poses.map((p) => p.bend[side]),
      fps,
      3.9,
      0.76,
    );
    const wrist = jointResponse(
      arm.map((angle, i) => -0.08 * angle + (angle - arm[Math.max(0, i - 1)]) * fps * 0.013),
      fps,
      3.4,
      0.62,
    );
    for (let i = 0; i < count; i++) {
      const row = poses[i];
      row.swing[side] = arm[i];
      row.bend[side] = elbow[i];
      row.wrist ??= { l: 0, r: 0 };
      row.wrist[side] = wrist[i];
    }
  }
}

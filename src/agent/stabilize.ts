import { Quaternion, Vector3 } from 'three';
import { handles } from '../core/curves';
import { clone, limbMode, sample, type ControlId } from '../core/model';
import { fitMidpoints } from './angularBalance';
import { flightPath, pressurePath } from './centroidal';
import { horizontal, orientation, position, round } from './contactGeometry';
import { demand } from './motionAudit';
import { Observer, type Observation } from './motionObservations';
import { physicalSettings, sides, type Settings } from './physicalModel';
import type { Clip, PoseSampler } from './poseSampler';
import { validateMotion } from './validation';
import { bake, vec, worldPatch, type Write } from './worldTracks';

export interface StabilizeOptions {
  plants?: boolean;
  support?: boolean;
  flight?: boolean;
  iterations?: number;
}

export function observations(sampler: PoseSampler, clip: Clip, cfg: Settings) {
  const observer = new Observer(sampler, clip, cfg);
  return Array.from({ length: clip.project.end + 1 }, (_, f) => observer.read(f, false));
}
const footSupport = (row: Observation) => row.witnesses.some((w) => w.effector.startsWith('foot_'));

function lockPlants(sampler: PoseSampler, clip: Clip, rows: Observation[], cfg: Settings) {
  const edits: Write[] = [],
    p = clip.project;
  const startAngles = new Map<string, Quaternion>();
  const patches = new Map<ControlId, Write[]>();
  const changed = new Set<ControlId>();
  for (const row of rows) {
    const f = row.frame,
      values = sampler.solve(clip, f);
    for (const c of row.witnesses) {
      const id = c.effector;
      const bone = sampler.rig.bones.get(id)!;
      const m = bone.matrixWorld;
      const key = id + ':' + c.start;
      if (!startAngles.has(key)) startAngles.set(key, orientation(m));
      const orient = c.patch === 'sole' ? startAngles.get(key) : undefined;
      const offset = c.point.clone().sub(position(m));
      if (orient) offset.applyQuaternion(orientation(m).invert()).applyQuaternion(orient);
      const desired = c.target.clone().sub(offset);
      const patch = worldPatch(sampler, clip, f, values, id, desired, orient);
      if (!patches.has(id)) patches.set(id, []);
      patches.get(id)!.push({ id, frame: f, patch });
      if (
        c.gapMm > cfg.tolerances.gapMm ||
        c.driftMm > cfg.tolerances.driftMm ||
        (id.startsWith('foot') &&
          row.clearances[id === 'foot_l' ? 'l' : 'r'] < -cfg.tolerances.penetrationMm)
      )
        changed.add(id);
    }
    for (const s of sides) {
      const id = ('foot_' + s) as ControlId;
      if (
        row.clearances[s] >= -cfg.tolerances.penetrationMm ||
        row.witnesses.some((w) => w.effector === id)
      )
        continue;
      const ankle = row.feet[s].clone();
      ankle.y -= row.clearances[s] / 1000;
      edits.push({ id, frame: f, patch: worldPatch(sampler, clip, f, values, id, ankle) });
    }
  }
  for (const id of changed) edits.push(...patches.get(id)!);
  return bake(p, edits);
}

/** Keep both target feet in reach while adjusting pressure. Move the pelvis down
 * for reach, never stretch a leg or drag the marked support point. */
export function movePelvis(sampler: PoseSampler, clip: Clip, shifts: Vector3[], reserve = 0.001) {
  const p = clip.project,
    rig = sampler.rig;
  const solutions = shifts.map((v, f) => {
    const values = sampler.solve(clip, f);
    const pelvis = rig.position('pelvis');
    const delta = v.clone();
    for (const s of sides) {
      if (limbMode(p, s === 'l' ? 'leg_l' : 'leg_r', f) !== 'ik')
        throw Error(
          'Use both legs in IK for support correction. Convert the corresponding limb before stabilizing.',
        );
      const start = rig.position('thigh_' + s);
      const ankle = vec(rig.footTarget(s, values).p);
      const length = rig.rest.get('calf_' + s)!.p.length() + rig.rest.get('foot_' + s)!.p.length();
      const reach = Math.max(length - reserve, 0);
      const distance = horizontal(start.clone().add(delta).sub(ankle)).lengthSq();
      const height = Math.sqrt(Math.max(0, reach * reach - distance));
      if (start.y > ankle.y) delta.y = Math.min(delta.y, ankle.y + height - start.y);
    }
    // Do not collapse a body in response to an impossible footprint.
    delta.y = Math.max(delta.y, -0.12);
    return { pelvis, delta };
  });
  // A short downward envelope avoids a sharp kink at the reach boundary.
  const window = Math.max(1, Math.round(p.fps * 0.065));
  const edits: Write[] = solutions.map(({ pelvis, delta }, frame) => {
    let y = delta.y;
    for (let d = -window; d <= window; d++) {
      const other = solutions[frame + d];
      if (other) y = Math.min(y, other.delta.y + 0.012 * (d / window) ** 2);
    }
    delta.y = y;
    const values = sampler.solve(clip, frame);
    return {
      id: 'hips',
      frame,
      patch: worldPatch(sampler, clip, frame, values, 'hips', pelvis.add(delta)),
    };
  });
  if (solutions.every((e) => e.delta.lengthSq() < 1e-14)) return [];
  return bake(p, edits);
}

export function centerSupport(
  sampler: PoseSampler,
  clip: Clip,
  cfg: Settings,
  rows: Observation[],
  guide?: Vector3[],
) {
  const p = clip.project;
  const desired: Vector3[] = [],
    heights: number[] = [],
    vertical: number[] = [];
  let peak = 0;
  rows.forEach((row, i) => {
    const answer = demand(rows, i, p.fps, cfg);
    const cop = answer?.cop;
    const difference = new Vector3();
    if (cop && answer.pressure) {
      const projection = answer.pressure;
      const inset = 0.01;
      if (guide) difference.copy(guide[i]).sub(cop);
      else if (projection.margin < inset) {
        const center = row.support
          .reduce((v, b) => v.add(b), new Vector3())
          .divideScalar(row.support.length);
        const inward = horizontal(center.sub(projection.projected)).clampLength(0, inset);
        difference.copy(projection.projected).add(inward).sub(cop);
      }
      peak = Math.max(peak, difference.length());
      difference.clampLength(0, 0.4);
    }
    heights.push(Math.max(0.1, row.com.y - cfg.floorY));
    vertical.push(
      (row.support.length ? Math.max(0.01, answer?.normal ?? 1) : 1e-5) * cfg.gravityMps2,
    );
    desired.push(difference.setY(0));
  });
  if (peak < 1e-5) return [];
  // Use the nearest measured pressure demand at a held boundary. Injecting a
  // zero here would create artificial acceleration in a static single stance.
  if (rows.length >= 3) {
    for (const [a, b] of [
      [0, 1],
      [rows.length - 1, rows.length - 2],
    ]) {
      desired[a] = desired[b].clone();
      heights[a] = heights[b];
      vertical[a] = vertical[b];
    }
  }
  const x = pressurePath(
    desired.map((v) => v.x),
    heights,
    vertical,
    p.fps,
  );
  const z = pressurePath(
    desired.map((v) => v.z),
    heights,
    vertical,
    p.fps,
  );
  const shifts = rows.map((_, i) =>
    new Vector3(x[i], 0, z[i]).multiplyScalar(1.05).clampLength(0, 0.12),
  );
  return movePelvis(sampler, clip, shifts);
}

/** Fit the mass path at the same time resolution as the audit. A cubic
 * through integer root keys alone can introduce large half-frame accelerations
 * when the torso rotates quickly, even if every integer mass target is exact. */
export function fitFlight(sampler: PoseSampler, clip: Clip, cfg: Settings, rows: Observation[]) {
  const p = clip.project;
  const edits: Write[] = [];
  const s = Math.max(2, cfg.substeps);
  const observer = new Observer(sampler, clip, cfg);
  const channels = ['px', 'py', 'pz'] as const;
  const ranges = [];
  for (let i = 1; i < rows.length - 1; i++) {
    if (footSupport(rows[i]) || !footSupport(rows[i - 1])) continue;
    const a = i - 1;
    while (i < rows.length && !footSupport(rows[i])) i++;
    if (i >= rows.length) break;
    const b = i;
    const path = flightPath(rows[a].com, rows[b].com, a, b, p.fps, cfg, s);
    const original = channels.map((ch) => {
      const curve = p.tracks.root.curves?.[ch];
      if (!curve) return {};
      const first = curve.keys.findIndex((k) => k.frame === a),
        last = curve.keys.findIndex((k) => k.frame === b);
      return {
        left: first >= 0 ? handles(curve, first).left : undefined,
        right: last >= 0 ? handles(curve, last).right : undefined,
        interpolation: curve.keys[last]?.interpolation,
      };
    });
    const positions = path.map((expected, j) => {
      const frame = a + j / s;
      const row = Number.isInteger(frame) ? rows[frame] : observer.read(frame, false);
      const root = vec(sample(p.tracks.root, frame).p).add(expected).sub(row.com).toArray();
      if (s !== 2 || Number.isInteger(frame)) edits.push({ id: 'root', frame, patch: { p: root } });
      return root;
    });
    ranges.push({ a, b, positions, original });
  }
  const written = bake(p, edits);
  for (const { a, b, positions, original } of ranges) {
    channels.forEach((ch, i) => {
      const curve = p.tracks.root.curves![ch]!;
      const first = curve.keys.find((k) => k.frame === a)!,
        last = curve.keys.find((k) => k.frame === b)!;
      // The editor's position curves store centimetres, solver poses use metres.
      if (s === 2)
        fitMidpoints(
          p,
          'root',
          ch,
          a,
          b,
          positions.map((v) => 100 * v[i]),
        );
      if (original[i].left) first.left = original[i].left;
      if (original[i].right) last.right = original[i].right;
      if (original[i].interpolation) last.interpolation = original[i].interpolation!;
    });
  }
  return { written, ranges: ranges.map((r) => [r.a, r.b]) };
}

function cost(report: ReturnType<typeof validateMotion>) {
  const x = report.physics!;
  const total = report.failures.reduce((v, f) => {
    if (f.kind !== 'physical') return v + 1e4;
    return v + Math.log1p(f.excess / Math.max(0.01, Math.abs(f.limit))) * (1 + f.to - f.from);
  }, 0);
  return x.ok && report.ok ? 0 : total;
}

/** Best-pass transaction. Keep an original solution when correction introduces new
 * anatomical violations or raises the residual. Surface every unresolved interval. */
export function stabilize(sampler: PoseSampler, clip: Clip, options: StabilizeOptions) {
  const { plants = true, support = true, flight = true, iterations = 4 } = options;
  if (
    [plants, support, flight].some((v) => typeof v !== 'boolean') ||
    !(plants || support || flight) ||
    !Number.isInteger(iterations) ||
    iterations < 1 ||
    iterations > 12
  )
    throw Error('Choose plant, support or flight repair and one through twelve iterations.');
  const cfg = physicalSettings(sampler, clip, clip.project.physicalModel ?? {});
  const check = () =>
    validateMotion(sampler, clip, undefined, undefined, {
      model: clip.project.physicalModel ?? {},
    });
  const before = check();
  let after = before,
    best = clip.project;
  const controls = new Set<ControlId>();
  const reasons = new Set<string>(),
    history: number[] = [];
  const reports = new Set(
    before.failures
      .filter((f) => f.kind !== 'physical')
      .map((f) => f.id + ':' + f.rule + ':' + f.frame),
  );
  if (!before.physics!.ok) {
    clip.project = clone(best);
    for (let pass = 0; pass < iterations; pass++) {
      const changed = new Set<ControlId>();
      const attempt = (fn: () => ControlId[]) => {
        const saved = clone(clip.project);
        try {
          for (const id of fn()) changed.add(id);
        } catch (error) {
          clip.project = saved;
          reasons.add((error as Error).message);
        }
      };
      const rows = () => observations(sampler, clip, cfg);
      const wants = (...rules: string[]) =>
        after.physics!.failures.some((f) => rules.includes(f.rule));
      if (plants && wants('footSlide', 'handSlip', 'floorPenetration', 'contactGap')) {
        attempt(() => lockPlants(sampler, clip, rows(), cfg));
        if ([...changed].some((id) => id.startsWith('foot_')))
          attempt(() =>
            movePelvis(
              sampler,
              clip,
              rows().map(() => new Vector3()),
            ),
          );
      }
      if (support && wants('support')) attempt(() => centerSupport(sampler, clip, cfg, rows()));
      if (flight && wants('flight')) {
        if (!cfg.contacts && options.flight !== true)
          reasons.add(
            'Confirm airborne intervals with explicit foot contacts or request flight repair.',
          );
        else attempt(() => fitFlight(sampler, clip, cfg, rows()).written);
      }
      if (!changed.size) break;
      const result = check();
      history.push(round(cost(result)));
      if (
        result.failures.some(
          (f) => f.kind !== 'physical' && !reports.has(f.id + ':' + f.rule + ':' + f.frame),
        ) ||
        cost(result) >= cost(after) - 1e-7
      ) {
        reasons.add(
          'Rejected a pass that increased residuals or introduced a joint or timing failure.',
        );
        break;
      }
      changed.forEach((id) => controls.add(id));
      after = result;
      best = clip.project;
      if (after.physics!.ok) break;
      clip.project = clone(best);
    }
  }
  clip.project = best;
  const blocked = after.physics!.failures.map(({ id, frame, remedy }) => ({
    id,
    frame,
    reason: remedy,
  }));
  return {
    before,
    after,
    controls: [...controls],
    passes: history.length,
    blocked,
    notes: [...reasons],
  };
}

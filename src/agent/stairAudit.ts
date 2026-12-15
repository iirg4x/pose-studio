import { MathUtils } from 'three';
import { round } from './contactGeometry';
import type { Observation } from './motionObservations';
import { sides, type Settings, type Side } from './physicalModel';
import type { Passage } from './shoePassages';
import type { SupportSample } from './supportTransfers';

function knee(row: Observation, side: Side) {
  const a = row.segments.find((q) => q.id === 'thigh_' + side)!.origin!;
  const b = row.segments.find((q) => q.id === 'calf_' + side)!.origin!;
  return round(MathUtils.radToDeg(b.clone().sub(a).angleTo(row.feet[side].clone().sub(b))));
}

/** Recover events from the current take. The original operation need not
 * be available. An edge crossing is measured at entry, before the later
 * plant brings the clearance of the same surface back to zero. */
export function stairAudit(
  cfg: Settings,
  rows: Observation[],
  passages: Passage[],
  history: SupportSample[],
) {
  const stairs = cfg.staircase!;
  const s = cfg.substeps;
  const steps = sides
    .flatMap((side) => {
      const plants = cfg.contacts!.filter((c) => c.effector === 'foot_' + side);
      return plants.slice(1).map((hold, index) => {
        const lift = plants[index].to,
          land = hold.from;
        const a = lift * s,
          b = land * s;
        const tread = Math.round((hold.target![1] - cfg.floorY) / stairs.riseM);
        const edges = passages.flatMap((p) => {
          if (
            p.side !== side ||
            p.entryClearanceMm === undefined ||
            p.from <= lift ||
            p.from > land
          )
            return [];
          const edge = cfg.treads.findIndex((t) => t.name === p.obstacle) + 1;
          return [{ tread: edge, frame: p.from, clearanceMm: p.entryClearanceMm }];
        });
        let peakBend = 0,
          peakFrame = 0,
          bodyWeights = 0,
          peakLoadAt = 0;
        for (let i = a; i <= b; i++) {
          const value = knee(rows[i], side);
          if (value > peakBend) {
            peakBend = value;
            peakFrame = i / s;
          }
        }
        let samples = 0,
          missing = 0;
        for (let i = b; i <= Math.min(hold.to * s, rows.length - 2); i++) {
          const load = history[i]?.load;
          samples++;
          if (!load) {
            missing++;
            continue;
          }
          const force = load[side] * load.bodyWeights;
          if (force > bodyWeights) {
            bodyWeights = force;
            peakLoadAt = i / s;
          }
        }
        return {
          side,
          tread,
          lift,
          land,
          heightM: round(hold.target![1]),
          edges,
          landingKneeDeg: knee(rows[b], side),
          swingKneeDeg: { frame: round(peakFrame), value: round(peakBend) },
          peakLoad:
            samples && !missing
              ? { frame: round(peakLoadAt), bodyWeights: round(bodyWeights) }
              : null,
          missingForceSamples: missing,
        };
      });
    })
    .sort((a, b) => a.land - b.land);
  const rise = rows.at(-1)!.com.y - rows[0].com.y;
  return {
    ...stairs,
    comRiseM: round(rise),
    potentialGainJ: round(cfg.totalKg * cfg.gravityMps2 * rise),
    steps,
  };
}

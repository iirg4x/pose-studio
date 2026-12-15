import type { reaction } from './centroidal';
import { round } from './contactGeometry';
import type { Observation } from './motionObservations';

type Source = Pick<Observation, 'frame' | 'supportBySide' | 'com' | 'loads' | 'segments'>;
type Support = 'l' | 'r' | 'both';
type Wrench = ReturnType<typeof reaction>;

// Signed contributions to the required vertical ground moment, evaluated
// about the centre of pressure. Translating the system as a whole does not
// count as one limb turning the body about its COM.
function breakdown(row: Source, w: Wrench, support: Support) {
  let bodyNm = 0;
  const c = row.com;
  const segments = w.parts
    .map((part, i) => {
      const { id, kg } = row.segments[i];
      const bone = part.body ?? id;
      const orbit =
        (part.point.z - c.z) * (part.force.x - kg * w.acceleration.x) -
        (part.point.x - c.x) * (part.force.z - kg * w.acceleration.z);
      const spin = part.torque.y;
      bodyNm += orbit + spin;
      return {
        segment: id,
        bone,
        side: bone.endsWith('_l') ? 'left' : bone.endsWith('_r') ? 'right' : 'center',
        orbitNm: round(orbit),
        spinNm: round(spin),
        totalNm: round(orbit + spin),
      };
    })
    .sort((a, b) => Math.abs(b.totalNm) - Math.abs(a.totalNm));
  const externalNm = row.loads.reduce(
    (sum, q) => sum - q.point.clone().sub(c).cross(q.force).y - q.torque.y,
    0,
  );
  // Drag acts through the COM. Its effect enters here via the net force.
  const pressureNm = c.clone().sub(w.cop!).cross(w.force).y;
  return {
    frame: round(row.frame),
    support,
    freeMomentNm: round(w.yaw!),
    bodyNm: round(bodyNm),
    externalNm: round(externalNm),
    pressureNm: round(pressureNm),
    segments,
  };
}

/** Keep only one peak per contact state, even when a full trace is off.
 * Report the demanded moment independently of the patch solver's verdict. */
export function floorTwist() {
  const peaks: Partial<Record<Support, ReturnType<typeof breakdown>>> = {};
  const count = { l: 0, r: 0, both: 0 };
  return {
    report: { count, peaks },
    observe(row: Source, w: Wrench) {
      const { l, r } = row.supportBySide;
      if (!w.cop || w.yaw === null || (!l.length && !r.length)) return;
      const support = l.length ? (r.length ? 'both' : 'l') : 'r';
      count[support]++;
      const prior = peaks[support];
      if (!prior || Math.abs(prior.freeMomentNm) < Math.abs(round(w.yaw)))
        peaks[support] = breakdown(row, w, support);
    },
  };
}

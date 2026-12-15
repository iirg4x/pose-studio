import { MathUtils, Quaternion, Vector3 } from 'three';
import { orientation } from './contactGeometry';
import type { Route } from './overgroundFeet';
import type { Clip, PoseSampler } from './poseSampler';
import { sides } from './physicalModel';
import { stepClock } from './walkRhythm';
import { bake, type Write } from './worldTracks';

// Low-order periodic fits to group medians, Horst et al. (2019,
// CC BY 4.0). See docs/MECHANICS.md for grouping and processing.
// Wrist coordinates are in mm relative to the pelvis. The bend and
// elbow swivel are in degrees. Terms are [mean,cos1,sin1,...,sin3].
const arcs = [
  {
    spanMm: 255.14,
    armZ: [57.396, -119.799, -10.321, 8.451, -19.841, -1.17, -0.383],
    armX: [254.836, 24.373, 3.176, -4.889, -3.018, -0.528, -3.527],
    swivel: [6.668, -9.568, -0.806, 0.065, -1.828, 0.436, -0.492],
    elbow: [35.112, -8.871, -0.746, 1.77, -1.709, -0.512, -0.359],
  },
  {
    spanMm: 372.28,
    armZ: [54.897, -180.903, -28.015, 8.683, -9.852, 0.641, -4.107],
    armX: [253.353, 22.296, 8.629, -0.37, -4.266, -0.739, -1.66],
    swivel: [4.144, -13.58, -2.013, -2.335, -2.234, 0.021, -0.818],
    elbow: [35.058, -16.584, -3.342, 3.289, 0.354, 0.379, -0.789],
  },
  {
    spanMm: 498.52,
    armZ: [41.512, -247.264, -38.196, -7.361, -15.023, 1.668, 1.729],
    armX: [245.057, 32.099, 8.705, -5.734, -6.565, 1.238, -3.985],
    swivel: [-3.715, -19.011, -6.282, -3.889, -3.547, -0.465, -0.838],
    elbow: [30.493, -18.591, -4.659, 2.107, 0.954, 0.699, -0.06],
  },
];

export function wristTarget(phase: number, travelM: number) {
  const mm = 1000 * travelM;
  const k = mm < arcs[1].spanMm ? 0 : 1;
  const a = arcs[k],
    b = arcs[k + 1];
  const u = MathUtils.clamp((mm - a.spanMm) / (b.spanMm - a.spanMm), 0, 1);
  const t = phase * 2 * Math.PI;
  const basis = [
    1,
    Math.cos(t),
    Math.sin(t),
    Math.cos(2 * t),
    Math.sin(2 * t),
    Math.cos(3 * t),
    Math.sin(3 * t),
  ];
  const wave = (v: number[]) => v.reduce((sum, q, j) => sum + q * basis[j], 0);
  // Set travel in metres without stretching the mean hand position.
  const advance = (v: typeof a) => v.armZ[0] + ((wave(v.armZ) - v.armZ[0]) * mm) / v.spanMm;
  const between = (key: 'armX' | 'elbow' | 'swivel') =>
    MathUtils.lerp(wave(a[key]), wave(b[key]), u);
  return {
    forward: MathUtils.lerp(advance(a), advance(b), u) / 1000,
    outward: between('armX') / 1000,
    bend: MathUtils.degToRad(between('elbow')),
    swivel: MathUtils.degToRad(between('swivel')),
  };
}

// A wrist arc alone underdetermines the arm. Preserve the measured elbow
// plane and flexion, letting the mannequin's own link lengths determine
// hand height. Move in the travel frame, even through a turn. Bake FK so
// torso counterrotation and the later support solve carry the arms along.
export function fitWristPath(sampler: PoseSampler, clip: Clip, route: Route, occupied?: 'l' | 'r') {
  const rhythm = route.rhythm;
  if (!rhythm?.wristTravelM) return;
  const rig = sampler.rig,
    p = clip.project,
    edits: Write[] = [];
  for (let frame = 0; frame <= p.end; frame++) {
    const clock = stepClock(rhythm, route.offset + frame);
    const influence =
      clock.edge *
      (1 -
        rhythm.startFromRest *
          (1 - MathUtils.smoothstep(frame, route.steps[0].land, route.steps[1].land)));
    if (influence === 0) continue;
    const v = sampler.solve(clip, frame),
      root = new Quaternion(...v.root.q);
    const pelvis = rig.position('pelvis'),
      forward = new Vector3(0, 0, 1).applyQuaternion(root);
    for (const side of sides) {
      if (side === occupied) continue;
      const sign = side === 'l' ? 1 : -1;
      const favor = rhythm.favor ? (rhythm.favor === side ? 1.06 : 0.94) : 1;
      const strength = clock.arm * favor * (1 + 0.32 * (clock.effort - 1));
      const phase = clock.step / 2 + (side === route.lead ? 0 : 0.5);
      const target = wristTarget(phase, rhythm.wristTravelM * strength);
      // The first return is smaller than a steady wrist excursion.
      // Fade the offset at the next contact, preserving the requested
      // amplitude and favour once the walker is at speed.
      if (rhythm.startFromRest && frame < route.steps[2].land) {
        const [a, b, c] = route.steps;
        const t =
          frame < b.land
            ? MathUtils.smoothstep(frame, a.land, b.land)
            : 1 - MathUtils.smoothstep(frame, b.land, c.land);
        target.forward -=
          rhythm.startFromRest *
          t *
          (side === route.lead ? 0.151 : 0.03) *
          Math.min(1, rhythm.wristTravelM / 0.37);
        // The arm has yet to reach a full cruising swing. Reduce the
        // elbow curl while solving for the very same wrist target.
        const returning =
          frame < b.land
            ? MathUtils.smoothstep((frame - a.land) / (b.land - a.land), 0.12, 0.7)
            : t;
        target.bend -=
          rhythm.startFromRest * returning * MathUtils.degToRad(side === route.lead ? 12 : 2);
      }
      const upper = side === 'l' ? 'upperarm_l' : 'upperarm_r';
      const lower = side === 'l' ? 'forearm_l' : 'forearm_r';
      const { start, mid, end } = sampler.chain(side === 'l' ? 'elbow_l' : 'elbow_r');
      const a = mid.clone().sub(start),
        b = end.clone().sub(mid);
      const l = a.length(),
        r = b.length(),
        bend = a.angleTo(b);
      const distance = Math.sqrt(l * l + r * r + 2 * l * r * Math.cos(target.bend));
      const wrist = new Vector3(sign * target.outward, 0, target.forward)
        .applyQuaternion(root)
        .add(pelvis)
        .sub(start);
      const y2 = distance ** 2 - wrist.x ** 2 - wrist.z ** 2;
      if (y2 <= 0)
        throw Error(
          'Wrist arc exceeds the available arm reach at frame ' + frame + '. Reduce wristTravelM.',
        );
      const axis = wrist.setY(-Math.sqrt(y2)).normalize();
      const normal = axis
        .clone()
        .cross(forward)
        .normalize()
        .applyAxisAngle(axis, sign * target.swivel);
      const along = (distance ** 2 + l * l - r * r) / (2 * distance);
      const height = (l * r * Math.sin(target.bend)) / distance;
      const aimed = axis
        .clone()
        .multiplyScalar(along)
        .addScaledVector(axis.clone().cross(normal), height)
        .normalize();
      const hinge = a.clone().cross(b).normalize();
      const swing = new Quaternion().setFromUnitVectors(a.clone().normalize(), aimed);
      const transported = hinge.clone().applyQuaternion(swing);
      const roll = Math.atan2(
        aimed.dot(transported.clone().cross(normal)),
        transported.dot(normal),
      );
      swing.premultiply(new Quaternion().setFromAxisAngle(aimed, roll));
      const basis = orientation(rig.bones.get(upper)!.matrixWorld);
      const fore = orientation(rig.bones.get('lowerarm_' + side)!.matrixWorld);
      const shoulder = basis.clone().invert().multiply(swing).multiply(basis);
      const flex = new Quaternion().setFromAxisAngle(
        hinge.applyQuaternion(fore.invert()),
        target.bend - bend,
      );
      for (const [id, change] of [
        [upper, shoulder],
        [lower, flex],
      ] as const) {
        const q = new Quaternion(...v[id].q)
          .multiply(new Quaternion().slerp(change, influence))
          .normalize();
        edits.push({ id, frame, patch: { q: q.toArray() } });
      }
    }
  }
  bake(p, edits);
}

import { Bone, MathUtils, Quaternion, Vector3 } from 'three';
import { limitsForBone } from '../core/boneLimits';
import { bendRule, type BendId } from '../core/bendRules';
import type { ActorMotion } from './actorMotion';
import { decompose, driver, jointName, tolerance } from './physics';
import { orientation, position, round } from './contactGeometry';

const axis = new Vector3(1, 0, 0);
const { radToDeg } = MathUtils;
const identity = new Quaternion();
type Side = 'left' | 'right' | 'center';
type Unit = 'deg' | 'mm' | '%';
type Result = {
  kind: 'character';
  rule: string;
  joint: string;
  bone: string;
  slot?: string;
  side: Side;
  frame: number;
  direction: 'above' | 'below';
  measured: number;
  limit: number;
  unit: Unit;
  excess: number;
  measuredDeg?: number;
  limitDeg?: number;
  remedy: string;
};

/** Evaluate the imported skeleton in the neutral anatomical coordinate
 * frames used to transfer it. A moving parent must never look like a
 * displaced finger, nor a turn of the root like a twisted pelvis. */
export function actorLimits(motion: ActorMotion, bones: Map<string, Bone>) {
  const { project, sub, body, headings } = motion;
  const { calibration, target, mapping } = body;
  const failures = new Map<string, Result>();
  const bends: Record<string, { frame: number; measuredDeg: number }> = {};
  const checks = [...bones].map(([name, bone]) => {
    const rest = target.rest.get(name);
    if (!rest) throw Error('Unknown imported joint ' + name);
    const neutral = calibration.get(name);
    const slot = neutral?.slot;
    const side: Side =
      slot?.endsWith('_l') || /^RigL[A-Z]/.test(name)
        ? 'left'
        : slot?.endsWith('_r') || /^RigR[A-Z]/.test(name)
          ? 'right'
          : 'center';
    const limit = slot ? limitsForBone(slot, project.boneLimits) : undefined;
    const joint = slot ? jointName(slot) : name;
    const hingeId =
      slot && /^(calf|lowerarm)_[lr]$/.test(slot)
        ? ((joint + '_' + slot.at(-1)) as BendId)
        : undefined;
    const rule = hingeId ? bendRule(hingeId, project.bendRules) : undefined;
    const next =
      slot && hingeId
        ? bones.get(mapping[(joint === 'knee' ? 'foot_' : 'hand_') + slot.at(-1)])
        : undefined;
    const rotationBase = rest.q.clone().normalize();
    const length = rest.p.length();
    const compare = (
      frame: number,
      key: string,
      value: number,
      bound: number | undefined,
      unit: Unit = 'deg',
    ) => {
      if (bound === undefined) return;
      if (!Number.isFinite(value))
        throw Error('Nonfinite ' + key + ' on ' + name + ' at frame ' + frame);
      const minimum = key.startsWith('min');
      const diff = minimum ? bound - value : value - bound;
      if (diff <= tolerance) return;
      const id = name + ':' + key;
      if ((failures.get(id)?.excess ?? 0) >= diff) return;
      const measured = round(value);
      failures.set(id, {
        kind: 'character',
        rule: key,
        joint,
        bone: name,
        slot,
        side,
        frame: round(frame),
        direction: minimum ? 'below' : 'above',
        measured,
        limit: bound,
        unit,
        excess: round(diff),
        ...(unit === 'deg' ? { measuredDeg: measured, limitDeg: bound } : {}),
        remedy: hingeId
          ? 'Review the limb reach, pole and adjacent contacts, then refit from the source.'
          : slot
            ? 'Inspect the source rotation for ' +
              slot +
              ' and its parent, then recheck the transfer.'
            : 'Restore the local bind transform of the unmapped helper and rebake.',
      });
    };
    function observe(frame: number, heading: Quaternion) {
      const local = bone.quaternion.clone().normalize();
      const drift = () =>
        bone
          .getWorldPosition(new Vector3())
          .distanceTo(rest!.p.clone().applyMatrix4(bone.parent!.matrixWorld)) * 1000;
      if (!neutral || !limit || !slot) {
        // End sites, finger tips, the head tip and platform markers
        // follow their parents. They have no authored local motion.
        compare(frame, 'maxDeviationDeg', radToDeg(rotationBase.angleTo(local)), 0.1);
        compare(frame, 'maxDriftMm', drift(), 1, 'mm');
        return;
      }
      if (hingeId && rule?.enabled && next) {
        const at = position(bone.matrixWorld);
        const flex = radToDeg(
          at
            .clone()
            .sub(position(bone.parent!.matrixWorld))
            .angleTo(position(next.matrixWorld).sub(at)),
        );
        compare(frame, 'minBend', flex, rule.minDeg);
        compare(frame, 'maxBend', flex, rule.maxDeg);
        if (!bends[hingeId] || flex > bends[hingeId].measuredDeg)
          bends[hingeId] = { frame: round(frame), measuredDeg: round(flex) };
      }
      if (!limit.enabled) return;
      // If C maps this bone's calibrated axes to the authoring axes,
      // C delta C^-1 expresses the *imported* rotation in those axes.
      const relative =
        slot === 'pelvis'
          ? neutral.worldInverse
              .clone()
              .multiply(heading.clone().invert())
              .multiply(orientation(bone.matrixWorld))
          : neutral.localInverse.clone().multiply(local);
      const delta = neutral.basis.clone().multiply(relative).multiply(neutral.inverse).normalize();
      if (limit.maxDeviationDeg !== undefined) {
        compare(frame, 'maxDeviationDeg', radToDeg(delta.angleTo(identity)), limit.maxDeviationDeg);
      } else {
        const { swing, twistDeg } = decompose(delta, axis);
        compare(frame, 'maxSwingDeg', swing.length(), limit.maxSwingDeg);
        compare(frame, 'maxTwistDeg', Math.abs(twistDeg), limit.maxTwistDeg);
        if (limit.minFlexDeg !== undefined && driver(project, frame, slot).mode !== 'ik') {
          const { axis: normal, offset } = neutral.hinge;
          const flex = swing.dot(normal) + offset;
          compare(frame, 'minFlexDeg', flex, limit.minFlexDeg);
          compare(frame, 'maxFlexDeg', flex, limit.maxFlexDeg);
          compare(
            frame,
            'maxSplayDeg',
            Math.abs(swing.dot(axis.clone().cross(normal))),
            limit.maxSplayDeg,
          );
        }
      }
      if (slot !== 'pelvis') {
        if (limit.maxDriftMm !== undefined)
          compare(frame, 'maxDriftMm', drift(), limit.maxDriftMm, 'mm');
        if (length > 1e-8) {
          compare(
            frame,
            'maxLengthChangePct',
            100 * Math.abs(bone.position.length() / length - 1),
            limit.maxLengthChangePct,
            '%',
          );
          if (bone.position.lengthSq() > 1e-14)
            compare(
              frame,
              'maxOffsetDeg',
              radToDeg(rest!.p.angleTo(bone.position)),
              limit.maxOffsetDeg,
            );
        }
      }
    }
    return { observe, helper: !slot, enabled: !limit || limit.enabled || !!rule?.enabled };
  });
  if (checks.length !== target.bones.size) throw Error('Incomplete target skeleton.');
  let samples = 0;
  function observe(i: number) {
    const heading = headings[Math.floor(i)].clone().slerp(headings[Math.ceil(i)], i % 1);
    for (const c of checks) c.observe(i / sub, heading);
    samples++;
  }
  function finish() {
    return {
      failures: [...failures.values()],
      boneChecks: {
        bones: checks.length,
        enabled: checks.filter((c) => c.enabled).length,
        helpers: checks.filter((c) => c.helper).length,
        samples,
        peakBends: bends,
      },
    };
  }
  return { observe, finish };
}

import { Vector3 } from 'three';
import { putPose } from '../rig/edits';
import { samplePose, solvePose } from '../rig/physics';
import { loadRig, readLinkLimit, saveRig } from '../rig/rigProject';
import type { Vec3 } from '../rig/types';
import { fields, validArray } from './keys';
import { fixLinks, linkLimits, readLinks, validateLinks } from './links';

const operations: Record<string, string[]> = {
  describe: [],
  rules: ['bones', 'reset'],
  read: ['frame'],
  sample: [],
  keys: [],
  key: ['frame', 'positions'],
  reach: ['frame', 'joint', 'p'],
  copyPose: ['frame', 'from'],
  moveKey: ['frame', 'to'],
  deleteKey: ['frame'],
  validate: ['frame'],
  fix: ['frame'],
};

function vector(value: unknown) {
  if (!validArray(value, 3, 999999)) throw Error('Expected a finite joint position [x,y,z].');
  return [...(value as Vec3)] as Vec3;
}

/** The rig workspace has its own native, position-only format. Keep mesh,
 * weight paint, obstacles, contacts and dynamics intact through its own codec. */
export async function runRigJob(job: unknown, input: Uint8Array, save = false) {
  fields(job, ['operations']);
  if (!Array.isArray(job.operations) || !job.operations.length)
    throw Error('Provide a non-empty operations array.');
  const { doc, source } = await loadRig(new File([new Uint8Array(input)], 'input.poserig'));
  const { joints, end } = doc;
  const frame = (value: unknown) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > end)
      throw Error('Expected an integer frame from 0 to ' + end + '.');
    return value;
  };
  const index = (value: unknown) => {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value >= joints.length
    )
      throw Error('Unknown joint index: ' + String(value));
    return value;
  };
  const ids = joints.map((_, i) => String(i));
  let links = linkLimits(joints);
  let edited = false,
    checked: ReturnType<typeof validateLinks> | undefined;
  const edit = () => {
    edited = true;
    checked = undefined;
  };
  const write = (at: number, positions: Vec3[]) => {
    doc.keys = putPose(doc, { frame: at, positions }).keys;
    edit();
  };
  const results: unknown[] = [];
  for (const [i, request] of job.operations.entries()) {
    try {
      fields(request);
      const op = request.op;
      if (typeof op !== 'string' || !Object.hasOwn(operations, op))
        throw Error('Unknown .poserig operation: ' + String(op));
      fields(request, ['op', ...operations[op]]);
      switch (op) {
        case 'describe':
          results.push({
            op,
            joints,
            pins: doc.pins,
            frames: doc.keys.map((k) => k.frame),
            bones: links.map(({ rest, ...link }) => ({ ...link, length: rest.length() })),
          });
          break;
        case 'rules': {
          if (request.reset !== undefined && typeof request.reset !== 'boolean')
            throw Error('reset must be boolean.');
          if (request.reset) {
            for (const joint of joints) delete joint.motionLimit;
            edit();
          }
          if (request.bones !== undefined) {
            fields(request.bones, ids.slice(1));
            for (const [key, patch] of Object.entries(request.bones)) {
              const joint = joints[Number(key)];
              joint.motionLimit = {
                ...joint.motionLimit,
                ...readLinkLimit(patch, joint.parent > 0),
              };
            }
            edit();
          }
          links = linkLimits(joints);
          results.push({
            op,
            boneLimits: Object.fromEntries(links.map((link) => [link.id, link.limit])),
          });
          break;
        }
        case 'keys':
          results.push({ op, keys: doc.keys });
          break;
        case 'read':
          results.push({ op, ...readLinks(doc, links, frame(request.frame)) });
          break;
        case 'sample':
          results.push({
            op,
            frames: Array.from({ length: end + 1 }, (_, f) => readLinks(doc, links, f)),
          });
          break;
        case 'key': {
          const at = frame(request.frame);
          fields(request.positions, ids);
          if (!Object.keys(request.positions).length)
            throw Error('Provide joint positions to key.');
          const positions = samplePose(joints, doc.keys, at);
          for (const [key, p] of Object.entries(request.positions))
            positions[Number(key)] = vector(p);
          write(at, positions);
          results.push({ op, frame: at, joints: Object.keys(request.positions).map(Number) });
          break;
        }
        case 'reach': {
          const at = frame(request.frame),
            id = index(request.joint),
            target = vector(request.p);
          const pose = solvePose(joints, samplePose(joints, doc.keys, at), id, target, doc.pins);
          write(at, pose);
          results.push({
            op,
            frame: at,
            joint: id,
            actual: pose[id],
            requested: target,
            errorMeters: new Vector3(...pose[id]).distanceTo(new Vector3(...target)),
          });
          break;
        }
        case 'copyPose': {
          const at = frame(request.frame);
          write(at, samplePose(joints, doc.keys, frame(request.from)));
          results.push({ ...request });
          break;
        }
        case 'deleteKey':
        case 'moveKey': {
          const at = frame(request.frame),
            key = doc.keys.find((k) => k.frame === at);
          if (!key) throw Error('No key at frame ' + at);
          doc.keys = doc.keys.filter((k) => k !== key);
          if (op === 'moveKey') {
            const to = frame(request.to);
            if (doc.keys.some((k) => k.frame === to)) throw Error('Destination already has a key.');
            write(to, key.positions);
          }
          edit();
          results.push({ ...request });
          break;
        }
        case 'validate':
        case 'fix': {
          const at = request.frame === undefined ? undefined : frame(request.frame);
          if (op === 'fix') {
            const result = fixLinks(doc, links, at);
            edited ||= result.changes.length > 0;
            checked = result.after;
            results.push({ op, ...result });
          } else {
            checked = validateLinks(doc, links, at);
            results.push({ op, ...checked });
          }
          break;
        }
      }
    } catch (error) {
      throw Error('operations[' + i + ']: ' + (error as Error).message);
    }
  }
  if (save && checked?.scope !== 'clip') {
    checked = validateLinks(doc, links);
    results.push({ op: 'validate', ...checked });
  }
  const output = save ? new Uint8Array(await saveRig(doc, source).arrayBuffer()) : undefined;
  return {
    report: {
      version: 1,
      format: 'poserig',
      fps: doc.settings.fps,
      end,
      ok: checked?.ok ?? true,
      checked: checked?.scope ?? null,
      edited,
      results,
    },
    output,
  };
}

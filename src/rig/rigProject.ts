import { MAX_SOURCE_BYTES, PROP_EXTENSIONS } from '../platform/sourceFiles';
import type { Joint, MotionSettings, PoseKey, Vec3 } from './types';

export type RigDocument = {
  joints: Joint[];
  keys: PoseKey[];
  pins: number[];
  settings: MotionSettings;
  end: number;
  resolution: number;
};

// POSERIG + version byte + uint32 LE metadata length, UTF-8 JSON, then the
// original model bytes. The model never needs to be encoded or copied into JS.
const signature = 'POSERIG';
const version = 1;
const headerSize = 12;
// Enough for 601 fully keyed poses of 128 joints at full numeric precision.
const maxMetadata = 8 * 1024 * 1024;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Invalid rig project data.');
  return value as Record<string, unknown>;
}

function numberIn(value: unknown, min: number, max: number, field: string, integer = false) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isInteger(value))
  )
    throw Error('Invalid ' + field + ' in rig project.');
  return value;
}

function point(value: unknown): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) throw Error('Expected a 3D joint position.');
  for (const coordinate of value)
    if (typeof coordinate !== 'number' || !Number.isFinite(Math.fround(coordinate)))
      throw Error('Invalid joint position.');
  return [value[0], value[1], value[2]];
}

// Validate both directions and project onto the known fields only. A project
// should never be saved successfully and then rejected by the same editor.
function readDocument(value: unknown): RigDocument {
  const doc = record(value);
  const end = numberIn(doc.end, 1, 600, 'end frame', true);
  const resolution = doc.resolution;
  if (typeof resolution !== 'number' || ![32, 64, 96, 128].includes(resolution))
    throw Error('Unsupported voxel resolution.');
  if (!Array.isArray(doc.joints) || doc.joints.length < 2 || doc.joints.length > 128)
    throw Error('A rig needs between 2 and 128 joints.');
  const joints: Joint[] = [];
  for (const entry of doc.joints) {
    const joint = record(entry);
    const id = joints.length;
    const parent = numberIn(joint.parent, id ? 0 : -1, id - 1, 'joint parent', true);
    const name = joint.name;
    if (typeof name !== 'string' || !name.trim()) throw Error('Invalid joint name.');
    const position = point(joint.position);
    if (id && position.every((v, i) => v === joints[parent].position[i]))
      throw Error('A joint overlaps its parent in the rest pose.');
    joints.push({ name, parent, position });
  }
  if (!Array.isArray(doc.keys) || doc.keys.length > end + 1) throw Error('Invalid rig keyframes.');
  const keys: PoseKey[] = [];
  let previous = -1;
  for (const entry of doc.keys) {
    const key = record(entry);
    const frame = numberIn(key.frame, previous + 1, end, 'keyframe order or range', true);
    if (!Array.isArray(key.positions) || key.positions.length !== joints.length)
      throw Error('Each keyframe needs one position per joint.');
    keys.push({ frame, positions: Array.from(key.positions, point) });
    previous = frame;
  }
  if (!Array.isArray(doc.pins) || doc.pins.length > joints.length)
    throw Error('Invalid pinned joints.');
  const pins = Array.from(doc.pins, (p) => numberIn(p, 0, joints.length - 1, 'pinned joint', true));
  if (new Set(pins).size !== pins.length) throw Error('A joint was pinned twice.');
  const s = record(doc.settings);
  const settings: MotionSettings = {
    fps: numberIn(s.fps, 12, 60, 'frame rate'),
    gravity: numberIn(s.gravity, 0, 30, 'gravity'),
    ground: numberIn(s.ground, -2, 2, 'ground height'),
    stiffness: numberIn(s.stiffness, 0, 1, 'stiffness'),
    damping: numberIn(s.damping, 0, 1, 'damping'),
    strength: numberIn(s.strength, 0, 1, 'strength'),
  };
  return { joints, keys, pins, settings, end, resolution };
}

function sourceInfo(value: unknown) {
  const { name, type, size, lastModified } = record(value);
  if (
    typeof name !== 'string' ||
    /[\\/\0]/.test(name) ||
    !PROP_EXTENSIONS.includes(name.split('.').pop()?.toLowerCase() ?? '') ||
    typeof type !== 'string'
  )
    throw Error('Invalid embedded model.');
  return {
    name,
    type,
    size: numberIn(size, 1, MAX_SOURCE_BYTES, 'model size', true),
    lastModified: numberIn(
      lastModified,
      Number.MIN_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
      'file date',
      true,
    ),
  };
}

export function saveRig(doc: RigDocument, source: File | null): Blob {
  const metadata = new TextEncoder().encode(
    JSON.stringify({
      doc: readDocument(doc),
      source: source === null ? null : sourceInfo(source),
    }),
  );
  if (metadata.length > maxMetadata) throw Error('Rig project metadata is too large.');
  const header = new Uint8Array(headerSize);
  header.set(new TextEncoder().encode(signature));
  header[7] = version;
  new DataView(header.buffer).setUint32(8, metadata.length, true);
  return new Blob([header, metadata, source ?? ''], { type: 'application/octet-stream' });
}

export async function loadRig(file: File): Promise<{ doc: RigDocument; source: File | null }> {
  const header = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
  if (header.length !== headerSize || new TextDecoder().decode(header.subarray(0, 7)) !== signature)
    throw Error('Choose a Pose Studio .poserig project.');
  if (header[7] !== version) throw Error('Unsupported rig project version.');
  const length = new DataView(header.buffer).getUint32(8, true);
  const offset = headerSize + length;
  if (length > maxMetadata || offset > file.size || file.size - offset > MAX_SOURCE_BYTES)
    throw Error('Invalid rig project size.');
  const bytes = await file.slice(headerSize, offset).arrayBuffer();
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw Error('Damaged rig project metadata.');
  }
  const metadata = record(data);
  const doc = readDocument(metadata.doc);
  const info = metadata.source === null ? null : sourceInfo(metadata.source);
  if ((info?.size ?? 0) !== file.size - offset)
    throw Error('Embedded model size does not match the project.');
  return { doc, source: info ? new File([file.slice(offset)], info.name, info) : null };
}

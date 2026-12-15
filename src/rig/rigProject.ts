import { MAX_SOURCE_BYTES, PROP_EXTENSIONS } from '../platform/sourceFiles';
import type { Joint, LinkLimit, MotionSettings, Obstacle, PoseKey, Vec3 } from './types';
import type { WeightPatch } from './weightPaint';

export type RigDocument = {
  joints: Joint[];
  keys: PoseKey[];
  pins: number[];
  settings: MotionSettings;
  end: number;
  resolution: number;
  learning?: number;
  refine?: boolean;
  paint?: WeightPatch[];
  contacts?: 'joints' | 'floor' | 'mesh';
  obstacle?: Obstacle;
};

// POSERIG + version byte + uint32 LE metadata length + UTF-8 JSON.
// v2 inserts paint rows, obstacle positions and obstacle indices (all LE)
// before the original model. The latter is always sliced directly from disk.
const signature = 'POSERIG';
const version = 2;
const headerSize = 12;
const maxVertices = 3_000_000;
const maxIndices = 12_000_000;
const rowBytes = 24; // uint32 vertex, 4 uint8 joints, 4 float32 weights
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
  if (!Array.isArray(value) || value.length !== 3) throw Error('Expected a 3D position.');
  for (const coordinate of value)
    if (typeof coordinate !== 'number' || !Number.isFinite(Math.fround(coordinate)))
      throw Error('Invalid 3D position.');
  return [value[0], value[1], value[2]];
}

export function readLinkLimit(input: unknown, hasIncomingParent: boolean) {
  const settings = record(input);
  const result: Partial<LinkLimit> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (key === 'enabled' && typeof value === 'boolean') result.enabled = value;
    else if (key === 'maxSwingDeg' || (key === 'maxBendDeg' && hasIncomingParent))
      result[key] = numberIn(value, 0, 180, key);
    else if (key === 'maxLengthChangePct') result[key] = numberIn(value, 0, 1000, key);
    else throw Error('Invalid link limit: ' + key);
  }
  return result;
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
    if (joint.motionLimit !== undefined) {
      if (!id) throw Error('The root has no incoming link.');
      joints[id].motionLimit = readLinkLimit(joint.motionLimit, parent > 0);
    }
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
  const result: RigDocument = { joints, keys, pins, settings, end, resolution };
  if (doc.learning !== undefined) result.learning = numberIn(doc.learning, 0, 1, 'learning');
  if (doc.refine !== undefined) {
    if (typeof doc.refine !== 'boolean') throw Error('Invalid refinement setting.');
    result.refine = doc.refine;
  }
  if (doc.contacts !== undefined) {
    if (doc.contacts !== 'joints' && doc.contacts !== 'floor' && doc.contacts !== 'mesh')
      throw Error('Invalid contact mode.');
    result.contacts = doc.contacts;
  }
  return result;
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

function checkPaint(row: WeightPatch, joints: number, seen: Uint8Array) {
  if (!Array.isArray(row) || row.length !== 9) throw Error('Invalid painted weight row.');
  const vertex = numberIn(row[0], 0, maxVertices - 1, 'painted vertex', true);
  const bit = 1 << (vertex & 7);
  if (seen[vertex >>> 3] & bit) throw Error('Duplicate painted vertex.');
  seen[vertex >>> 3] |= bit;
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    numberIn(row[i + 1], 0, joints - 1, 'painted joint', true);
    sum += Math.fround(numberIn(row[i + 5], 0, 1, 'painted weight'));
  }
  if (Math.abs(sum - 1) > 1e-5) throw Error('Painted weights must sum to one.');
}

function encodePaint(rows: WeightPatch[], joints: number) {
  if (!Array.isArray(rows) || rows.length > maxVertices)
    throw Error('Invalid painted vertex count.');
  const bytes = new DataView(new ArrayBuffer(rows.length * rowBytes));
  const seen = new Uint8Array(maxVertices / 8);
  let offset = 0;
  for (const row of rows) {
    checkPaint(row, joints, seen);
    bytes.setUint32(offset, row[0], true);
    for (let i = 0; i < 4; i++) {
      bytes.setUint8(offset + 4 + i, row[i + 1]);
      bytes.setFloat32(offset + 8 + 4 * i, row[i + 5], true);
    }
    offset += rowBytes;
  }
  return bytes.buffer;
}

async function decodePaint(payload: Blob, joints: number) {
  const rows: WeightPatch[] = [];
  const seen = new Uint8Array(maxVertices / 8);
  // Bound the extra working memory while expanding the sparse row list.
  const chunk = rowBytes * 65536;
  for (let start = 0; start < payload.size; start += chunk) {
    const bytes = new DataView(await payload.slice(start, start + chunk).arrayBuffer());
    for (let p = 0; p < bytes.byteLength; p += rowBytes) {
      const row: WeightPatch = [bytes.getUint32(p, true), 0, 0, 0, 0, 0, 0, 0, 0];
      for (let i = 0; i < 4; i++) {
        row[i + 1] = bytes.getUint8(p + 4 + i);
        row[i + 5] = bytes.getFloat32(p + 8 + 4 * i, true);
      }
      checkPaint(row, joints, seen);
      rows.push(row);
    }
  }
  return rows;
}

function obstacleInfo(value: unknown) {
  const { name, offset, scale, vertices, indices } = record(value);
  if (typeof name !== 'string' || !name.trim() || name.includes('\0'))
    throw Error('Invalid obstacle name.');
  const indexCount = numberIn(indices, 3, maxIndices, 'obstacle index count', true);
  if (indexCount % 3) throw Error('Incomplete obstacle triangles.');
  return {
    name,
    offset: point(offset),
    scale: numberIn(scale, 0.01, 10, 'obstacle scale'),
    vertices: numberIn(vertices, 3, maxVertices, 'obstacle vertex count', true),
    indices: indexCount,
  };
}

function checkObstacle({ positions, triangles, scale, offset }: Obstacle) {
  const count = positions.length / 3;
  // Collision detection transforms the coordinates into another Float32Array.
  if (!positions.every((v, i) => Number.isFinite(Math.fround(v * scale + offset[i % 3]))))
    throw Error('Invalid obstacle position.');
  if (!triangles.every((v) => v < count)) throw Error('Invalid obstacle triangle index.');
}

// Convert between system and little endian. On little-endian platforms the
// obstacle buffers can be used directly, including nonzero-offset views.
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function convertOrder(data: Float32Array | Uint32Array) {
  if (littleEndian) return data;
  const output = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  const view = new DataView(output.buffer);
  for (let i = 0; i < output.length; i += 4) view.setUint32(i, view.getUint32(i), true);
  return output;
}

export function saveRig(doc: RigDocument, source: File | null): Blob {
  const clean = readDocument(doc);
  const binary: BlobPart[] = [];
  if (doc.paint !== undefined) binary.push(encodePaint(doc.paint, clean.joints.length));
  let obstacle;
  if (doc.obstacle !== undefined) {
    const { positions, triangles, name, offset, scale } = doc.obstacle;
    if (!(positions instanceof Float32Array) || !(triangles instanceof Uint32Array))
      throw Error('Invalid obstacle geometry.');
    obstacle = obstacleInfo({
      name,
      offset,
      scale,
      vertices: positions.length / 3,
      indices: triangles.length,
    });
    checkObstacle(doc.obstacle);
    binary.push(convertOrder(positions), convertOrder(triangles));
  }
  const metadata = new TextEncoder().encode(
    JSON.stringify({
      doc: clean,
      paintRows: doc.paint?.length,
      obstacle,
      source: source === null ? null : sourceInfo(source),
    }),
  );
  if (metadata.length > maxMetadata) throw Error('Rig project metadata is too large.');
  const header = new Uint8Array(headerSize);
  header.set(new TextEncoder().encode(signature));
  // Keep plain documents readable by older releases when possible.
  header[7] =
    binary.length ||
    clean.learning !== undefined ||
    clean.refine !== undefined ||
    clean.contacts !== undefined
      ? version
      : 1;
  new DataView(header.buffer).setUint32(8, metadata.length, true);
  return new Blob([header, metadata, ...binary, source ?? ''], {
    type: 'application/octet-stream',
  });
}

export async function loadRig(file: File): Promise<{ doc: RigDocument; source: File | null }> {
  const header = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
  if (header.length !== headerSize || new TextDecoder().decode(header.subarray(0, 7)) !== signature)
    throw Error('Choose a Pose Studio .poserig project.');
  if (header[7] !== 1 && header[7] !== version) throw Error('Unsupported rig project version.');
  const length = new DataView(header.buffer).getUint32(8, true);
  const offset = headerSize + length;
  if (length > maxMetadata || offset > file.size) throw Error('Invalid rig project size.');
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
  const fields = record(metadata.doc);
  if (fields.paint !== undefined || fields.obstacle !== undefined)
    throw Error('Rig geometry and paint must use binary sections.');
  if (header[7] === 1 && (metadata.paintRows !== undefined || metadata.obstacle !== undefined))
    throw Error('Unsupported binary sections in rig project version 1.');
  const rows =
    metadata.paintRows === undefined
      ? undefined
      : numberIn(metadata.paintRows, 0, maxVertices, 'painted vertex count', true);
  const obstacle = metadata.obstacle === undefined ? undefined : obstacleInfo(metadata.obstacle);
  const obstacleOffset = offset + (rows ?? 0) * rowBytes;
  const sourceOffset =
    obstacleOffset + (obstacle ? (obstacle.vertices * 3 + obstacle.indices) * 4 : 0);
  // Verify all lengths before allocating arrays from untrusted headers.
  if ((info?.size ?? 0) !== file.size - sourceOffset)
    throw Error('Embedded model size does not match the project.');
  if (rows !== undefined)
    doc.paint = await decodePaint(file.slice(offset, obstacleOffset), doc.joints.length);
  if (obstacle) {
    const { vertices, indices, name, scale, offset: translation } = obstacle;
    const buffer = await file.slice(obstacleOffset, sourceOffset).arrayBuffer();
    const data = convertOrder(new Uint32Array(buffer));
    const positions = new Float32Array(data.buffer, 0, vertices * 3);
    const triangles = new Uint32Array(data.buffer, vertices * 12, indices);
    doc.obstacle = { name, scale, offset: translation, positions, triangles };
    checkObstacle(doc.obstacle);
  }
  return { doc, source: info ? new File([file.slice(sourceOffset)], info.name, info) : null };
}

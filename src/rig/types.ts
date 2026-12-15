import type { BufferGeometry, Material } from 'three';

export type Vec3 = [number, number, number];
export type LinkLimit = {
  enabled: boolean;
  maxSwingDeg: number;
  maxLengthChangePct: number;
  maxBendDeg?: number;
};
// Overrides live on the incoming link so a branch edit can remap joint indices safely.
export type Joint = {
  name: string;
  parent: number;
  position: Vec3;
  motionLimit?: Partial<LinkLimit>;
};
export type PoseKey = { frame: number; positions: Vec3[] };
export type MotionSettings = {
  gravity: number;
  stiffness: number;
  damping: number;
  ground: number;
  strength: number;
  fps: number;
};
export type WeightResult = {
  indices: Uint16Array;
  weights: Float32Array;
  fallbackVertices: number;
  occupiedVoxels: number;
};
export type MeshData = {
  name: string;
  geometry: BufferGeometry;
  materials: Material[];
  positions: Float32Array;
  triangles: Uint32Array;
  joints?: Joint[];
  motion?: { keys: PoseKey[]; fps: number; end: number };
};

export type Obstacle = {
  positions: Float32Array;
  triangles: Uint32Array;
  name: string;
  offset: Vec3;
  scale: number;
};

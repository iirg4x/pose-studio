import { autoRig } from './autoRig';
import { voxelWeights } from './voxelWeights';
import { refineWeights } from './refineWeights';
import { solveContacts } from './meshContacts';
import { simulate } from './physics';
import type { Task } from './jobs';

self.onmessage = ({ data }: MessageEvent<Task>) => {
  try {
    switch (data.kind) {
      case 'suggest':
        return self.postMessage({ value: autoRig(data.positions, data.triangles, data.mode) });
      case 'bind': {
        const { positions, triangles, joints, resolution } = data;
        const raw = voxelWeights(positions, triangles, joints, resolution);
        const value = data.refine ? refineWeights(positions, triangles, joints, raw) : raw;
        return self.postMessage(
          { value },
          { transfer: [value.indices.buffer, value.weights.buffer] },
        );
      }
      case 'motion': {
        const { joints, keys, pins, end, settings } = data.doc;

        const frames = simulate(joints, keys, pins, end, settings);
        const { surface } = data;
        const { obstacle, contacts } = data.doc;
        const world =
          obstacle && contacts === 'mesh'
            ? {
                positions: obstacle.positions.map(
                  (p, i) => p * obstacle.scale + obstacle.offset[i % 3],
                ),
                triangles: obstacle.triangles,
              }
            : undefined;
        const value = surface
          ? solveContacts(
              joints,
              frames,
              pins,
              settings.ground,
              surface.binding,
              surface.positions,
              surface.triangles,
              contacts === 'mesh',
              world,
            )
          : { frames, corrected: 0, unresolved: 0 };
        return self.postMessage({ value });
      }
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not process this mesh.' });
  }
};

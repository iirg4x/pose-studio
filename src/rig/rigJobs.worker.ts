import { autoRig } from './autoRig';
import { voxelWeights } from './voxelWeights';
import { simulate } from './physics';
import type { Task } from './jobs';

self.onmessage = ({ data }: MessageEvent<Task>) => {
  try {
    switch (data.kind) {
      case 'suggest':
        return self.postMessage({ value: autoRig(data.positions, data.triangles, data.mode) });
      case 'bind': {
        const value = voxelWeights(data.positions, data.triangles, data.joints, data.resolution);
        return self.postMessage(
          { value },
          { transfer: [value.indices.buffer, value.weights.buffer] },
        );
      }
      case 'motion': {
        const { joints, keys, pins, end, settings } = data.doc;
        return self.postMessage({ value: simulate(joints, keys, pins, end, settings) });
      }
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not process this mesh.' });
  }
};

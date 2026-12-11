import { useEffect, useState } from 'react';
import type { Joint, Vec3, WeightResult, MeshData } from './types';
import type { RigDocument } from './rigProject';

export type RigMode = 'auto' | 'chain' | 'biped' | 'quadruped';
type Geometry = Pick<MeshData, 'positions' | 'triangles'>;
export type Task =
  | ({ kind: 'bind'; joints: Joint[]; resolution: number; refine: boolean } & Geometry)
  | ({ kind: 'suggest'; mode: RigMode } & Geometry)
  | {
      kind: 'motion';
      doc: Omit<RigDocument, 'paint'>;
      surface?: Geometry & { binding: WeightResult };
    };
type Results = {
  bind: WeightResult;
  suggest: Joint[];
  motion: { frames: Vec3[][]; corrected: number; unresolved: number };
};

// Replace obsolete jobs instead of letting a long bind delay a newer edit.
export function runRigTask<T extends Task>(task: T, signal?: AbortSignal) {
  return new Promise<Results[T['kind']]>((resolve, reject) => {
    const worker = new Worker(new URL('./rigJobs.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => {
      worker.terminate();
      signal?.removeEventListener('abort', abort);
    };
    function abort() {
      finish();
      reject(new DOMException('Cancelled', 'AbortError'));
    }
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      finish();
      if (data.error) reject(Error(data.error));
      else resolve(data.value);
    };
    worker.onerror = (e) => {
      finish();
      reject(Error(e.message || 'Computation stopped. Try a lower resolution.'));
    };
    try {
      worker.postMessage(task);
    } catch (err) {
      finish();
      reject(err);
    }
  });
}

export function useRigTask<T extends Task>(task: T | null, delay = 0) {
  const [result, set] = useState<{ task: T; value?: Results[T['kind']]; error?: string }>();
  useEffect(() => {
    if (!task || task === result?.task) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        runRigTask(task, controller.signal).then(
          (value) => {
            if (!controller.signal.aborted) set({ task, value });
          },
          (error) => {
            if (!controller.signal.aborted) set({ task, error: error.message });
          },
        ),
      delay,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [task, delay, result]);
  return task === result?.task ? result : undefined;
}

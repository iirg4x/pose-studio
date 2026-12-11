import { useLayoutEffect, useRef, useState } from 'react';
import { Bone, Focus, Orbit } from 'lucide-react';
import type { MeshData } from './types';
import { rigView, type StageState } from './rigView';

export function RigStage({
  mesh,
  status,
  mode,
  ...props
}: Omit<StageState, 'visible' | 'orbit' | 'surface'> & {
  mesh: MeshData;
  status: string;
  mode: 'rig' | 'motion';
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    overlay = useRef<HTMLCanvasElement>(null);
  const view = useRef<ReturnType<typeof rigView> | null>(null);
  const [visible, show] = useState(true),
    [orbit, lock] = useState(false),
    [failed, fail] = useState(false);
  useLayoutEffect(() => {
    try {
      view.current = rigView(canvas.current!, overlay.current!, mesh);
      fail(false);
    } catch {
      fail(true);
    }
    return () => {
      view.current?.dispose();
      view.current = null;
    };
  }, [mesh]);
  useLayoutEffect(() =>
    view.current?.update({ ...props, visible, orbit, surface: mode === 'motion' }),
  );
  return (
    <section className="rig-stage" aria-label="3D rig editor">
      <canvas
        ref={canvas}
        aria-label="Drag joints to pose, drag empty space to orbit, pinch to zoom"
      />
      <canvas ref={overlay} aria-hidden />
      <div className="rig-tools">
        <button
          title="Orbit only"
          aria-label="Orbit only"
          aria-pressed={orbit}
          onClick={() => lock(!orbit)}
        >
          <Orbit />
        </button>
        <button title="Frame mesh" aria-label="Frame mesh" onClick={() => view.current?.fit()}>
          <Focus />
        </button>
        <button
          title="Show joints"
          aria-label="Show joints"
          aria-pressed={visible}
          onClick={() => show(!visible)}
        >
          <Bone />
        </button>
        <span />
        {(['front', 'side', 'top'] as const).map((side) => (
          <button key={side} onClick={() => view.current?.fit(side)}>
            {side}
          </button>
        ))}
      </div>
      <div className="rig-hint" role="status">
        {failed
          ? 'WebGL is unavailable. Enable hardware acceleration to preview.'
          : status ||
            (orbit || (!visible && mode === 'rig' && !props.brush)
              ? 'Drag to orbit. Pinch to zoom.'
              : mode === 'rig'
                ? props.brush
                  ? 'Paint the mesh. Use Orbit to rotate.'
                  : 'Drag a joint to fit the mesh'
                : 'Drag the mesh or a joint to key a pose')}
      </div>
    </section>
  );
}

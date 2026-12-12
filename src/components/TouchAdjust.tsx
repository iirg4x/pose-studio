import { useEffect, useRef, useState } from 'react';
import { Minus, Plus, Move, RotateCw } from 'lucide-react';
import { studio } from '../core/store';

type Props = {
  position: number[];
  angles: number[];
  locked: boolean;
  pivot: boolean;
  rotation: boolean;
  edit: (axis: number, value: number, rotation: boolean) => void;
};
export function TouchAdjust({ position, angles, locked, pivot, rotation, edit }: Props) {
  const [axis, select] = useState(0);
  const [fine, setFine] = useState(false);
  const drag = useRef<{ id: number; x: number; start: number; started: boolean } | null>(null);
  const rotate = rotation || pivot;
  const values = rotate ? angles : position;
  const unit = rotate ? '°' : ' cm';
  const step = (rotate ? 1 : 0.5) * (fine ? 0.1 : 1);
  const name = (rotate ? 'Rotation ' : 'Position ') + 'XYZ'[axis];
  const nudge = (direction: number) => {
    if (locked || drag.current) return;
    studio.beginGesture();
    try {
      edit(axis, values[axis] + direction * step, rotate);
    } finally {
      studio.endGesture();
    }
  };
  const finish = (id: number) => {
    if (drag.current?.id !== id) return;
    const moved = drag.current.started;
    drag.current = null;
    if (moved) studio.endGesture();
  };
  useEffect(
    () => () => {
      if (drag.current?.started) studio.endGesture();
      drag.current = null;
    },
    [],
  );
  return (
    <div className="touch-adjust">
      <div className="adjust-mode">
        <button
          aria-pressed={!rotate}
          disabled={pivot}
          onClick={() => studio.patch({ mode: 'translate' })}
        >
          <Move size={16} />
          Move
        </button>
        <button aria-pressed={rotate} onClick={() => studio.patch({ mode: 'rotate' })}>
          <RotateCw size={16} />
          Rotate
        </button>
      </div>
      <div className="adjust-axes">
        {values.map((v, i) => (
          <button
            key={i}
            aria-label={'Adjust ' + 'XYZ'[i]}
            aria-pressed={i === axis}
            onClick={() => select(i)}
          >
            <b>{'XYZ'[i]}</b>
            <span>{Number(v.toFixed(rotate ? 1 : 2))}</span>
          </button>
        ))}
      </div>
      <div className="adjust-wheel">
        <button disabled={locked} aria-label={'Decrease ' + name} onClick={() => nudge(-1)}>
          <Minus size={18} />
        </button>
        <div
          role="slider"
          tabIndex={locked ? -1 : 0}
          aria-label={name}
          aria-disabled={locked}
          aria-valuemin={rotate ? -180 : Math.min(-10000, values[axis])}
          aria-valuemax={rotate ? 180 : Math.max(10000, values[axis])}
          aria-valuenow={Number(values[axis].toFixed(2))}
          aria-valuetext={Number(values[axis].toFixed(2)) + unit}
          onKeyDown={(e) => {
            if (['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(e.key)) {
              e.preventDefault();
              e.stopPropagation();
              nudge(e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1);
            }
          }}
          onPointerDown={(e) => {
            if (locked || !e.isPrimary || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, x: e.clientX, start: values[axis], started: false };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d || d.id !== e.pointerId || locked) return;
            const dx = e.clientX - d.x;
            if (!d.started) {
              if (Math.abs(dx) < 3) return;
              studio.beginGesture();
              d.started = true;
            }
            edit(axis, d.start + (dx * step) / 5, rotate);
          }}
          onPointerUp={(e) => finish(e.pointerId)}
          onPointerCancel={(e) => finish(e.pointerId)}
          onLostPointerCapture={(e) => finish(e.pointerId)}
          style={{ backgroundPositionX: (((values[axis] / step) * 5) % 40) + 'px' }}
        />
        <button disabled={locked} aria-label={'Increase ' + name} onClick={() => nudge(1)}>
          <Plus size={18} />
        </button>
      </div>
      <div className="adjust-sensitivity">
        <span>
          {locked
            ? 'Control locked'
            : 'Drag to adjust · ' + Number(step.toFixed(2)) + unit + ' per tap'}
        </span>
        <button aria-pressed={fine} onClick={() => setFine((v) => !v)}>
          Fine
        </button>
      </div>
    </div>
  );
}

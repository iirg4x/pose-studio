import { ChevronLeft, ChevronRight, Diamond, Pause, Play, Trash2 } from 'lucide-react';
import type { RigDocument } from './rigProject';

type Props = {
  doc: RigDocument;
  frame: number;
  seek: (n: number) => void;
  playing: boolean;
  toggle: () => void;
  keyPose: () => void;
  remove: () => void;
  ready: boolean;
};
export function RigTimeline({
  doc: { keys, end },
  frame,
  seek,
  playing,
  toggle,
  keyPose,
  remove,
  ready,
}: Props) {
  const keyed = keys.some((k) => k.frame === frame);
  const prev = keys.filter((k) => k.frame < frame).at(-1)?.frame ?? 0;
  const next = keys.find((k) => k.frame > frame)?.frame ?? end;
  return (
    <div className="rig-time">
      <div className="rig-transport">
        <button aria-label="Previous pose" onClick={() => seek(prev)}>
          <ChevronLeft />
        </button>
        <button
          className="rig-primary"
          aria-label={playing ? 'Pause motion' : 'Play motion'}
          disabled={!ready}
          onClick={toggle}
        >
          {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
        </button>
        <button aria-label="Next pose" onClick={() => seek(next)}>
          <ChevronRight />
        </button>
      </div>
      <output>
        {frame} <span>/ {end}</span>
      </output>
      <div className="rig-track">
        <div className="rig-ticks">
          {keys.map(({ frame: f }) => (
            <i aria-hidden key={f} style={{ left: (f / end) * 100 + '%' }} />
          ))}
        </div>
        <input
          aria-label="Motion frame"
          type="range"
          min={0}
          max={end}
          step={1}
          value={frame}
          onChange={(e) => seek(+e.target.value)}
        />
      </div>
      <button
        className="rig-key"
        onClick={keyPose}
        disabled={keyed || !ready}
        aria-label={keyed ? 'Pose keyed' : 'Add pose'}
      >
        <Diamond fill={keyed ? 'currentColor' : 'none'} />
        {keyed ? 'Keyed' : 'Add pose'}
      </button>
      <button aria-label="Remove pose" title="Remove pose" disabled={!keyed} onClick={remove}>
        <Trash2 />
      </button>
    </div>
  );
}

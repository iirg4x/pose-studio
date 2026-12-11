import { BodyFollowButton } from './BodyFollowButton';
import { Focus, Orbit, Scan, Crosshair } from 'lucide-react';
import { useState, type RefObject } from 'react';
import type { StudioScene } from '../scene/StudioScene';
import type { TouchTool } from '../scene/touchGestures';
import { studio } from '../core/store';
import './viewport-touch.css';

interface Props {
  runtime: RefObject<StudioScene | null>;
  selection: string;
  hidden: boolean;
}

export function ViewportTouchTools({ runtime, selection, hidden }: Props) {
  const [framed, setFramed] = useState('');
  const selected = !!selection && framed !== selection;
  const focus = () => {
    if (selected) runtime.current?.frameSelected();
    else if (selection) runtime.current?.resetView();
    else runtime.current?.frameScene();
    setFramed(selected ? selection : '');
  };
  const [tool, select] = useState<TouchTool>('pose');
  const toggle = (next: TouchTool) => {
    const choice = next === tool ? 'pose' : next;
    runtime.current?.setTouchTool(choice);
    select(choice);
    studio.patch({
      message:
        choice === 'orbit'
          ? 'Orbit only. Tap Orbit again to pose.'
          : choice === 'fine'
            ? 'Fine posing at quarter speed'
            : 'Direct posing',
    });
  };
  return (
    <div className="viewport-touch" hidden={hidden} data-editor-overlay>
      <div className="viewport-touch-tools" role="group" aria-label="Touch viewport tools">
        <button
          type="button"
          aria-label={selected ? 'Frame selected' : selection ? 'Reset view' : 'Frame scene'}
          title={selected ? 'Frame selected controls' : selection ? 'Reset view' : 'Fit the scene'}
          onClick={focus}
        >
          {selected ? <Focus size={17} /> : <Scan size={17} />}
          <span>{selected ? 'Frame' : selection ? 'Reset' : 'Fit'}</span>
        </button>
        <button
          type="button"
          aria-label="Orbit only"
          aria-pressed={tool === 'orbit'}
          title="Orbit without moving or selecting controls"
          onClick={() => toggle('orbit')}
        >
          <Orbit size={17} />
          <span>Orbit</span>
        </button>
        <button
          type="button"
          aria-label="Fine posing"
          aria-pressed={tool === 'fine'}
          title="Drag controls at quarter speed"
          onClick={() => toggle('fine')}
        >
          <Crosshair size={17} />
          <span>Fine</span>
        </button>
        <BodyFollowButton compact />
      </div>
    </div>
  );
}

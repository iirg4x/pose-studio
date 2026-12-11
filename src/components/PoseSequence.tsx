import { createContext, useContext, useState, type ReactNode } from 'react';
import { ArrowUp, ArrowDown, Plus, X } from 'lucide-react';
import { studio } from '../core/store';
import { capturePose } from '../core/library';
import { planSequence, type Path, type Step } from '../core/poseSequence';
import { useStudioSelector } from '../hooks';

type Draft = { clipId?: string; steps: Step[]; path: Path };
const SequenceContext = createContext<{ draft: Draft; setDraft: (next: Draft) => void } | null>(
  null,
);

// Touch drawers unmount when returning to the viewport. Keep the draft above
// the drawer and keep rapid timing edits local to the sequence consumer.
export function SequenceSession({ children }: { children: ReactNode }) {
  const clipId = useStudioSelector((s) => s.workspace?.activeId);
  const [draft, setDraft] = useState<Draft>({ clipId, steps: [], path: 'once' });
  if (clipId !== draft.clipId) setDraft({ clipId, steps: [], path: 'once' });
  return (
    <SequenceContext.Provider value={{ draft, setDraft }}>{children}</SequenceContext.Provider>
  );
}

export function PoseSequence({
  active,
  id,
  close,
  savePose,
}: {
  active: boolean;
  id: string;
  close: () => void;
  savePose: () => void;
}) {
  const frame = useStudioSelector((s) => (active && !s.playing ? s.frame : 0));
  const { workspace, project, playing } = studio.state;
  const { draft, setDraft } = useContext(SequenceContext)!;
  const { steps, path } = draft;
  const [choice, choose] = useState('');
  const [error, fail] = useState('');
  if (!active || !workspace || !project) return null;
  const scope = steps[0]?.pose.scope;
  const available = workspace.poses.filter(
    (p) => (!scope || scope === p.scope) && (p.scope === 'control' || p.layer === project.editing),
  );
  const selected = available.find((p) => p.id === choice);
  const change = (items: Step[]) => {
    fail('');
    setDraft({ ...draft, steps: items });
  };
  const move = (index: number, delta: number) => {
    const next = steps.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    change(next);
  };
  const add = () => {
    const s = studio.state;
    const pose = selected ?? {
      ...capturePose(project, s.frame, s.drafts, scope ?? 'rig', s.selected),
      name: 'Frame ' + s.frame,
    };
    change([
      ...steps,
      { pose, frames: steps.at(-1)?.frames || Math.max(1, Math.round(project.fps / 2)) },
    ]);
  };
  let end = frame,
    issue = '';
  try {
    end = planSequence(frame, steps, path).end;
  } catch (e) {
    issue = (e as Error).message;
  }
  const insert = () => {
    try {
      studio.insertSequence(steps, path);
      change([]);
      close();
    } catch (e) {
      fail((e as Error).message);
    }
  };
  return (
    <section
      role="tabpanel"
      id={id}
      aria-labelledby={id + '-tab'}
      className="library-panel sequence-library"
      data-editor-overlay
    >
      <div className="sequence-add">
        <select
          aria-label="Pose for sequence"
          value={selected?.id ?? ''}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">Current {scope === 'control' ? 'control' : 'rig'} pose</option>
          {available.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.scope === 'control' ? ' (control)' : ''}
            </option>
          ))}
        </select>
        <button onClick={add} disabled={playing} aria-label="Add pose to sequence">
          <Plus size={16} />
          Add
        </button>
      </div>
      {!steps.length ? (
        <div className="empty-library">
          <strong>Build a pose sequence</strong>
          <span>
            Add two or more poses, then set the frames between them. Start with the current pose or
            use saved poses.
          </span>
          {!available.length && <button onClick={savePose}>Save a pose</button>}
        </div>
      ) : (
        <>
          <div className="sequence-info">
            Frames to next pose {scope === 'control' ? ' / Selected control' : ''}
          </div>
          <ol className="sequence-list">
            {steps.map((step, i) => (
              <li key={i}>
                <span title={step.pose.name}>
                  {i + 1}. {step.pose.name}
                </span>
                {i < steps.length - 1 || path === 'loop' ? (
                  <input
                    type="number"
                    min={1}
                    max={2400}
                    inputMode="numeric"
                    aria-label={'Frames after pose ' + (i + 1)}
                    value={step.frames || ''}
                    onChange={(e) =>
                      change(
                        steps.map((x, n) =>
                          n === i ? { ...x, frames: Number(e.target.value) } : x,
                        ),
                      )
                    }
                  />
                ) : (
                  <small>End</small>
                )}
                <button
                  disabled={!i}
                  onClick={() => move(i, -1)}
                  aria-label={'Move pose ' + (i + 1) + ' up'}
                >
                  <ArrowUp size={15} />
                </button>
                <button
                  disabled={i === steps.length - 1}
                  onClick={() => move(i, 1)}
                  aria-label={'Move pose ' + (i + 1) + ' down'}
                >
                  <ArrowDown size={15} />
                </button>
                <button
                  onClick={() => change(steps.filter((_, n) => n !== i))}
                  aria-label={'Remove pose ' + (i + 1) + ' from sequence'}
                >
                  <X size={16} />
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      <div className="sequence-end">
        <select
          aria-label="Sequence playback"
          value={path}
          onChange={(e) => {
            setDraft({ ...draft, path: e.target.value as Path });
            fail('');
          }}
        >
          <option value="once">Insert keys</option>
          <option value="loop">Loop to first</option>
          <option value="return">Ping-pong</option>
        </select>
        <button disabled={playing || steps.length < 2 || !!issue} onClick={insert}>
          Insert sequence
        </button>
      </div>
      <small role="status">
        {issue ||
          error ||
          (playing
            ? 'Pause to edit'
            : steps.length < 2
              ? 'Starts at frame ' + frame
              : 'Frames ' +
                frame +
                ' to ' +
                end +
                ' / ' +
                Number(((end - frame) / project.fps).toFixed(2)) +
                ' s. Replaces keys at step frames.' +
                (path === 'once' ? '' : ' Sets loop range.'))}
      </small>
    </section>
  );
}

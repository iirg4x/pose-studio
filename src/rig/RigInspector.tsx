import { useState } from 'react';
import { Bone, Pin, Plus, Trash2, WandSparkles, Layers } from 'lucide-react';
import type { RigDocument } from './rigProject';
import type { Vec3, WeightResult } from './types';
import { addBranch, motionLoop, removeTip, type Rhythm } from './edits';
import type { RigMode } from './jobs';

type Brush = { mode: 'off' | 'add' | 'remove'; amount: number; radius: number };
type InspectorProps = {
  name: string;
  brush: Brush;
  setBrush: (value: Brush) => void;
  predict: () => void;
  samples: number;
  frame: number;
  report?: { unresolved: number; corrected: number };
  pickObstacle: () => void;

  doc: RigDocument;
  change: (next: RigDocument) => void;
  mode: 'rig' | 'motion';
  switchMode: (m: 'rig' | 'motion') => void;
  id: number;
  select: (id: number) => void;
  binding?: WeightResult;
  points: Vec3[];
  move: (target: Vec3) => void;
  suggest: (mode: RigMode) => void;
  weights: boolean;
  toggle: () => void;
  create: (doc: RigDocument) => void;
};
function NumberField({
  title,
  value,
  update,
  min = -1000,
  max = 1000,
  step = 0.01,
}: {
  title: string;
  value: number;
  update: (n: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  const [draft, set] = useState<string>();
  return (
    <label>
      {title}
      <input
        aria-label={title}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft ?? Number(value.toFixed(3))}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={() => {
          const n = Number(draft);
          if (draft && Number.isFinite(n)) {
            const next = Math.min(max, Math.max(min, step === 1 ? Math.round(n) : n));
            if (next !== value) update(next);
          }
          set(undefined);
        }}
      />
    </label>
  );
}

function Slider({
  title,
  value,
  max = 1,
  min = 0,
  update,
}: {
  title: string;
  value: number;
  max?: number;
  min?: number;
  update: (v: number) => void;
}) {
  const [draft, set] = useState<number>();
  function commit() {
    if (draft !== undefined && draft !== value) update(draft);
    set(undefined);
  }
  return (
    <label className="rig-slider">
      {title}
      <input
        type="range"
        min={min}
        max={max}
        value={draft ?? value}
        style={{
          backgroundImage:
            'linear-gradient(to right, var(--accent) ' +
            (((draft ?? value) - min) / (max - min)) * 100 +
            '%, var(--border) 0)',
        }}
        step={max <= 1 ? 0.01 : 0.1}
        aria-label={title}
        onChange={(e) => set(+e.target.value)}
        onPointerUp={commit}
        onBlur={commit}
        onKeyUp={commit}
        onPointerCancel={() => set(undefined)}
      />
      <output>
        {max === 1 ? Math.round((draft ?? value) * 100) + '%' : Number((draft ?? value).toFixed(2))}
      </output>
    </label>
  );
}

export function RigInspector({
  name,
  brush,
  setBrush,
  predict,
  samples,
  frame,
  report,
  pickObstacle,
  doc,
  change,
  mode,
  switchMode,
  id,
  select,
  binding,
  points,
  move,
  suggest,
  weights,
  toggle,
  create,
}: InspectorProps) {
  const { joints, pins, keys, settings } = doc;
  const [previousStrength, rememberStrength] = useState(0.8);
  const [method, setMethod] = useState<RigMode>('auto'),
    [rhythm, setRhythm] = useState<Rhythm>('wave');
  const tip = !joints.some((j) => j.parent === id);
  const pinned = pins.includes(id),
    rig = mode === 'rig';
  const parameter = (key: keyof typeof settings) => (n: number) =>
    change({ ...doc, settings: { ...settings, [key]: n } });
  const last = keys.at(-1)?.frame ?? 0;
  return (
    <aside className="rig-inspector" aria-label={rig ? 'Rig properties' : 'Animation properties'}>
      <header className="rig-heading">
        {rig ? <Bone /> : <Layers />}
        <div>
          <strong>{name}</strong>
          <span>{rig ? 'Rig properties' : 'Animation properties'}</span>
        </div>
      </header>
      <div key={mode} className="rig-fields">
        {rig && (
          <section>
            <h3>
              Skeleton <span>{joints.length} joints</span>
            </h3>
            <div className="rig-row">
              <select
                aria-label="Rig method"
                value={method}
                onChange={(e) => setMethod(e.target.value as RigMode)}
              >
                <option value="auto">From shape</option>
                <option value="chain">Chain</option>
                <option value="biped">Biped</option>
                <option value="quadruped">Quadruped</option>
              </select>
              <button className="rig-primary" onClick={() => suggest(method)}>
                <WandSparkles />
                Auto rig
              </button>
            </div>
            <p>
              {method === 'biped'
                ? 'Use a front-facing T-pose (+Z).'
                : method === 'quadruped'
                  ? 'Face the positive end of the longest horizontal axis.'
                  : 'The new skeleton replaces the rig and poses. Undo restores both.'}
            </p>
          </section>
        )}
        <section>
          <h3>
            Selected joint{' '}
            <span>
              {rig ? (joints[id].parent < 0 ? 'Root' : 'Rest pose') : pins.length + ' pinned'}
            </span>
          </h3>
          <div className="rig-row">
            <select
              aria-label="Selected joint"
              value={id}
              onChange={(e) => select(+e.target.value)}
            >
              {joints.map((j, i) => (
                <option key={i} value={i}>
                  {i + 1}. {j.name}
                  {!rig && pins.includes(i) ? ' (pinned)' : ''}
                </option>
              ))}
            </select>
            {rig ? (
              <>
                <button
                  disabled={joints.length >= 128}
                  onClick={() => {
                    change(addBranch(doc, id));
                    select(joints.length);
                  }}
                  title="Add a child to this joint"
                  aria-label="Add joint"
                >
                  <Plus />
                </button>
                <button
                  disabled={!id || joints.length <= 2 || joints.some((j) => j.parent === id)}
                  onClick={() => {
                    change(removeTip(doc, id));
                    select(joints[id].parent);
                  }}
                  title="Remove end joint"
                  aria-label="Remove end joint"
                >
                  <Trash2 />
                </button>
              </>
            ) : (
              <button
                aria-pressed={pinned}
                onClick={() =>
                  change({ ...doc, pins: pinned ? pins.filter((i) => i !== id) : [...pins, id] })
                }
              >
                <Pin />
                {pinned ? 'Pinned' : 'Pin'}
              </button>
            )}
          </div>
          <div className="rig-xyz" key={id}>
            {['X', 'Y', 'Z'].map((axis, i) => (
              <NumberField
                title={axis}
                key={axis}
                value={points[id][i]}
                update={(value) => {
                  const target: Vec3 = [...points[id]];
                  target[i] = value;
                  move(target);
                }}
              />
            ))}
          </div>
          {!rig && (
            <p>
              {pins.length
                ? 'Pinned joints follow their keyed paths.'
                : 'No pins. The rig follows a ballistic arc between poses, then falls.'}
            </p>
          )}
        </section>
        {rig ? (
          <section>
            <h3>
              Voxel weights{' '}
              <span>
                {binding ? binding.occupiedVoxels.toLocaleString() + ' cells' : 'Binding...'}
              </span>
            </h3>
            <div className="rig-row">
              <select
                aria-label="Voxel resolution"
                value={doc.resolution}
                onChange={(e) => change({ ...doc, resolution: +e.target.value })}
              >
                <option value={32}>32 / Draft</option>
                <option value={64}>64 / Balanced</option>
                <option value={96}>96 / Fine</option>
                <option value={128}>128 / High</option>
              </select>
              <button aria-pressed={weights} disabled={!binding} onClick={toggle}>
                Influence
              </button>
            </div>

            <div className="rig-row">
              <button
                aria-pressed={!!doc.refine}
                onClick={() => change({ ...doc, refine: !doc.refine })}
              >
                Refine weights
              </button>
              <span>{doc.paint?.length ?? 0} painted</span>
            </div>
            {weights && (
              <>
                <div className="rig-row rig-paint">
                  <button
                    aria-pressed={brush.mode === 'add'}
                    onClick={() =>
                      setBrush({ ...brush, mode: brush.mode === 'add' ? 'off' : 'add' })
                    }
                  >
                    Paint
                  </button>
                  <button
                    aria-pressed={brush.mode === 'remove'}
                    onClick={() =>
                      setBrush({ ...brush, mode: brush.mode === 'remove' ? 'off' : 'remove' })
                    }
                  >
                    Erase
                  </button>
                  <button
                    disabled={!doc.paint?.length}
                    onClick={() => change({ ...doc, paint: undefined })}
                  >
                    Reset paint
                  </button>
                </div>
                {brush.mode !== 'off' && (
                  <>
                    <Slider
                      title="Radius"
                      value={brush.radius}
                      min={0.01}
                      max={0.5}
                      update={(radius) => setBrush({ ...brush, radius })}
                    />
                    <Slider
                      title="Amount"
                      value={brush.amount}
                      update={(amount) => setBrush({ ...brush, amount })}
                    />
                  </>
                )}
              </>
            )}
            {weights && tip && (
              <p>
                Tip joints have no outgoing bone. Select {joints[joints[id].parent].name} to inspect
                this segment.
              </p>
            )}
            {weights && (
              <div className="rig-scale">
                0% <i />
                100%
              </div>
            )}
            <p>
              {binding?.fallbackVertices
                ? binding.fallbackVertices.toLocaleString() +
                  ' vertices use distance fallback. Add a joint inside detached parts or increase resolution.'
                : 'Use a closed mesh for best results. Higher detail takes more time and memory.'}
            </p>
            <button className="rig-continue" onClick={() => switchMode('motion')}>
              Pose and animate
            </button>
          </section>
        ) : (
          <>
            <section>
              <h3>
                Pose prediction <span>{samples} examples</span>
              </h3>
              <Slider
                title="Assist"
                value={doc.learning ?? 0}
                update={(learning) => change({ ...doc, learning })}
              />
              <div className="rig-row">
                <button
                  className="rig-continue"
                  disabled={!samples || !doc.learning || keys.some((k) => k.frame === frame)}
                  onClick={predict}
                >
                  <WandSparkles />
                  Predict pose
                </button>
                <span>Frame {frame}</span>
              </div>
              <p>
                {samples
                  ? 'Drag to use the learned pose or predict at an empty frame.'
                  : 'Key two different poses to learn how the joints move together.'}
              </p>
            </section>
            <section>
              <h3>
                Physics{' '}
                <button
                  className="rig-check"
                  aria-pressed={settings.strength > 0}
                  onClick={() => {
                    if (settings.strength) rememberStrength(settings.strength);
                    parameter('strength')(settings.strength ? 0 : previousStrength);
                  }}
                >
                  {settings.strength ? 'Physics on' : 'Physics off'}
                </button>
              </h3>
              <Slider title="Strength" value={settings.strength} update={parameter('strength')} />
              <Slider
                title="Gravity"
                max={30}
                value={settings.gravity}
                update={parameter('gravity')}
              />
              <Slider
                title="Stiffness"
                value={settings.stiffness}
                update={parameter('stiffness')}
              />
              <Slider title="Damping" value={settings.damping} update={parameter('damping')} />
              <Slider
                title="Floor"
                min={-2}
                max={2}
                value={settings.ground}
                update={parameter('ground')}
              />
            </section>
            <section>
              <h3>Mesh contacts</h3>
              <select
                aria-label="Contact solver"
                value={doc.contacts ?? 'joints'}
                onChange={(e) =>
                  change({ ...doc, contacts: e.target.value as RigDocument['contacts'] })
                }
              >
                <option value="joints">Joints only</option>
                <option value="floor">Mesh and floor</option>
                <option value="mesh">Floor, self and obstacle</option>
              </select>
              {doc.contacts === 'mesh' && (
                <>
                  <div className="rig-row">
                    <button onClick={pickObstacle}>
                      {doc.obstacle ? 'Replace obstacle' : 'Add obstacle'}
                    </button>
                    {doc.obstacle && (
                      <button
                        aria-label="Remove obstacle"
                        onClick={() => change({ ...doc, obstacle: undefined })}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                  {doc.obstacle && (
                    <>
                      <h3>{doc.obstacle.name}</h3>
                      <div className="rig-xyz">
                        {['X', 'Y', 'Z'].map((a, i) => (
                          <NumberField
                            key={a}
                            title={'D' + a}
                            value={doc.obstacle!.offset[i]}
                            update={(n) => {
                              const offset: Vec3 = [...doc.obstacle!.offset];
                              offset[i] = n;
                              change({ ...doc, obstacle: { ...doc.obstacle!, offset } });
                            }}
                          />
                        ))}
                      </div>
                      <div className="rig-xyz">
                        <NumberField
                          title="Scale"
                          min={0.01}
                          max={10}
                          value={doc.obstacle.scale}
                          update={(scale) =>
                            change({ ...doc, obstacle: { ...doc.obstacle!, scale } })
                          }
                        />
                      </div>
                    </>
                  )}
                </>
              )}
              {doc.contacts && doc.contacts !== 'joints' && (
                <p role="status">
                  {report
                    ? report.corrected +
                      ' frames corrected. ' +
                      (report.unresolved
                        ? report.unresolved + ' still intersect. Check pins or adjust the pose.'
                        : 'No remaining contacts detected.')
                    : 'Checking mesh contacts...'}
                </p>
              )}
            </section>
            <section>
              <h3>Generate a loop</h3>
              <div className="rig-row">
                <select
                  aria-label="Motion pattern"
                  value={rhythm}
                  onChange={(e) => setRhythm(e.target.value as Rhythm)}
                >
                  <option value="wave">Wave</option>
                  <option value="sway">Sway</option>
                  <option value="bounce">Bounce</option>
                </select>
                <button onClick={() => create(motionLoop(doc, points, rhythm))}>
                  <WandSparkles />
                  Generate
                </button>
              </div>
              <p>
                Start from this pose, pin the root and replace the keys. Undo restores the previous
                motion.
              </p>
              <div className="rig-xyz">
                <NumberField
                  title="End"
                  value={doc.end}
                  min={Math.max(1, last)}
                  max={600}
                  step={1}
                  update={(end) => change({ ...doc, end })}
                />
                <NumberField
                  title="FPS"
                  value={settings.fps}
                  min={12}
                  max={60}
                  step={1}
                  update={parameter('fps')}
                />
              </div>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}

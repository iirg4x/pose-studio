import { revealGroup } from './revealGroup';
import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Collapse } from './Motion';
import './inspector-groups.css';
import { CONTROLS } from '../core/controls';
import type { ControlId } from '../core/controls';

export function ControlMask({
  ids,
  excluded,
  labels,
  mode,
  change,
}: {
  ids: ControlId[];
  excluded: ControlId[];
  labels: Record<ControlId, string>;
  mode: 'exclude' | 'include';
  change: (ids: ControlId[]) => void;
}) {
  const treeId = useId();
  const [open, setOpen] = useState(() => new Set(['Left arm', 'Right arm']));
  const groups = [...new Set(ids.map((id) => CONTROLS[id].group))],
    prefix = mode === 'exclude' ? 'Exclude ' : 'Layer includes ';
  const checked = (id: ControlId) =>
    mode === 'exclude' ? excluded.includes(id) : !excluded.includes(id);
  const set = (targets: ControlId[], value: boolean) =>
    change(
      (mode === 'exclude' ? value : !value)
        ? [...new Set([...excluded, ...targets])]
        : excluded.filter((id) => !targets.includes(id)),
    );
  const item = (id: ControlId) => (
    <label className="control-mask-item" key={id}>
      <input
        type="checkbox"
        aria-label={prefix + labels[id]}
        checked={checked(id)}
        onChange={(e) => set([id], e.target.checked)}
      />
      <span>{labels[id]}</span>
    </label>
  );
  return (
    <div className="control-mask-tree">
      {groups.map((group, index) => {
        const members = ids.filter((id) => CONTROLS[id].group === group);
        if (members.length === 1) return item(members[0]);
        const count = members.filter(checked).length,
          expanded = open.has(group),
          groupId = treeId + '-' + index;
        return (
          <div className="control-mask-group" key={group}>
            <div className="control-mask-header">
              <label title={prefix + group + ' group'}>
                <input
                  type="checkbox"
                  aria-label={prefix + group + ' group'}
                  checked={count === members.length}
                  ref={(node) => {
                    if (node) node.indeterminate = count > 0 && count < members.length;
                  }}
                  onChange={(e) => set(members, e.target.checked)}
                />
              </label>
              <button
                type="button"
                aria-label={(expanded ? 'Collapse ' : 'Expand ') + group + ' mask'}
                aria-expanded={expanded}
                aria-controls={expanded ? groupId : undefined}
                onClick={(event) => {
                  if (!expanded) revealGroup(event.currentTarget.closest('.control-mask-group'));
                  const next = new Set(open);
                  expanded ? next.delete(group) : next.add(group);
                  setOpen(next);
                }}
              >
                <span>{group}</span>
                <small>
                  {count}/{members.length}
                </small>
                <ChevronDown size={15} aria-hidden />
              </button>
            </div>
            <Collapse open={expanded}>
              <div id={groupId} className="control-mask-children">
                {members.map(item)}
              </div>
            </Collapse>
          </div>
        );
      })}
    </div>
  );
}

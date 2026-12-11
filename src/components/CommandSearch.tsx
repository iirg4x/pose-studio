import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import type { Menu, MenuItem } from './MenuBar';

type Command = Exclude<MenuItem, 'separator'>;

export function findCommands(menus: Menu[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return menus.flatMap(({ label: group, items }) =>
    items
      .filter((item): item is Command => item !== 'separator')
      .filter((item) => {
        const text = [group, item.label, item.shortcut].join(' ').toLowerCase();
        return terms.every((term) => text.includes(term));
      })
      .map((item) => ({ group, item })),
  );
}

export function CommandSearch({
  menus,
  query,
  change,
  browse,
  run,
  disabled,
}: {
  menus: Menu[];
  query: string;
  change: (query: string) => void;
  browse?: (last: boolean) => void;
  run: (command: Command) => void;
  disabled: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [index, setIndex] = useState(-1);
  const searching = !!query.trim();
  const matches = searching ? findCommands(menus, query) : [];
  const enabled = matches.flatMap(({ item }, i) => (item.disabled ? [] : [i]));
  const active = disabled ? undefined : enabled.includes(index) ? index : enabled[0];
  const reset = (text: string) => {
    setIndex(-1);
    change(text);
  };
  useLayoutEffect(() => {
    if (active !== undefined)
      document.getElementById(id + active)?.scrollIntoView({ block: 'nearest' });
  }, [active, query, id]);
  return (
    <>
      <div className="command-field">
        <Search size={16} aria-hidden />
        <input
          ref={input}
          className="command-input"
          role="combobox"
          aria-label="Find a command"
          placeholder="Find a command"
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          aria-autocomplete="list"
          aria-expanded={searching}
          aria-controls={searching ? id : undefined}
          aria-activedescendant={active === undefined ? undefined : id + active}
          value={query}
          onChange={(e) => reset(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const up = e.key === 'ArrowUp';
              if (!searching) browse?.(up);
              else if (active !== undefined)
                setIndex(
                  enabled[
                    (enabled.indexOf(active) + (up ? -1 : 1) + enabled.length) % enabled.length
                  ],
                );
            } else if (e.key === 'Enter' && active !== undefined) {
              e.preventDefault();
              if (!e.repeat) run(matches[active].item);
            }
          }}
        />
        {query ? (
          <button
            aria-label="Clear search"
            onClick={() => {
              reset('');
              input.current?.focus();
            }}
          >
            <X size={15} />
          </button>
        ) : matchMedia('(pointer: fine)').matches ? (
          <kbd>/</kbd>
        ) : null}
      </div>
      {searching && (
        <>
          <div id={id} role="listbox" aria-label="Matching commands" className="command-results">
            {matches.map(({ group, item }, i) => (
              <button
                key={group + item.label}
                id={id + i}
                role="option"
                tabIndex={-1}
                aria-selected={active === i}
                disabled={disabled || item.disabled}
                onMouseDown={(e) => e.preventDefault()}
                onPointerMove={() => {
                  if (!item.disabled) setIndex(i);
                }}
                onClick={() => run(item)}
              >
                <span>
                  {item.label}
                  <small>
                    {group}
                    {item.checked !== undefined && (item.checked ? ' · On' : ' · Off')}
                  </small>
                </span>
                {item.checked && <Check aria-hidden size={14} />}
                {item.shortcut && <kbd>{item.shortcut}</kbd>}
              </button>
            ))}
          </div>
          {!matches.length && <p role="status">No matching commands</p>}
        </>
      )}
    </>
  );
}

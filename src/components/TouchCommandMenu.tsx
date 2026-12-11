import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CommandSearch } from './CommandSearch';
import type { Menu, MenuItem } from './MenuBar';

export function TouchCommandMenu({
  menus,
  project,
  recent,
  close,
  updates,
}: {
  menus: Menu[];
  project: ReactNode;
  recent: ReactNode;
  close: () => void;
  updates: boolean;
}) {
  const [query, setQuery] = useState('');
  const available = menus.filter((menu) => menu.label !== 'Window');
  const file = available.find((menu) => menu.label === 'File')!;
  const help = available.find((menu) => menu.label === 'Help')!;
  const commands = file.items.filter((item) => item !== 'separator');
  const helpItems: MenuItem[] = [...help.items];
  if (updates)
    helpItems.push({
      label: 'App and project updates…',
      run: () => window.dispatchEvent(new Event('pose-show-updates')),
    });
  const run = (command: Exclude<MenuItem, 'separator'>) => {
    close();
    command.run();
  };
  const render = (item: MenuItem) => {
    if (item === 'separator') return null;
    const Icon = item.icon;
    return (
      <button key={item.label} disabled={item.disabled} onClick={() => run(item)}>
        {Icon && <Icon size={16} aria-hidden />}
        {item.label.replace(/\.$/, '…')}
      </button>
    );
  };
  return (
    <div className="file-menu" data-editor-overlay>
      <div className="project-heading">
        <strong>Project</strong>
        <button aria-label="Close project menu" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <CommandSearch
        menus={available.map((menu) => (menu === help ? { ...help, items: helpItems } : menu))}
        disabled={false}
        query={query}
        change={setQuery}
        run={run}
      />
      {!query.trim() && (
        <>
          {project}
          {commands.filter((item) => item.icon).map(render)}
          {recent}
          <hr />
          {commands.filter((item) => !item.icon).map(render)}
          <h4>Help</h4>
          {helpItems.map(render)}
        </>
      )}
    </div>
  );
}

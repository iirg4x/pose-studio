import { CircleHelp, File, RefreshCw, X } from 'lucide-react';
import { useState, type HTMLAttributes, type ReactNode } from 'react';
import { CommandSearch } from './CommandSearch';
import type { Menu, MenuItem } from './MenuBar';

export function TouchCommandMenu({
  menus,
  project,
  recent,
  close,
  updates,
  ...presence
}: {
  menus: Menu[];
  project: ReactNode;
  recent: ReactNode;
  close: () => void;
  updates: boolean;
} & HTMLAttributes<HTMLDivElement>) {
  const [query, setQuery] = useState('');
  const available = menus.filter((menu) => menu.label !== 'Window');
  const file = available.find((menu) => menu.label === 'File')!;
  const help = available.find((menu) => menu.label === 'Help')!;
  const helpItems: MenuItem[] = [...help.items];
  if (updates)
    helpItems.push({
      icon: RefreshCw,
      label: 'App and project updates…',
      run: () => window.dispatchEvent(new Event('pose-show-updates')),
    });
  const run = (command: Exclude<MenuItem, 'separator'>) => {
    close();
    command.run();
  };
  const render = (item: MenuItem, index: number) => {
    if (item === 'separator') return <hr key={'group-' + index} />;
    const Icon = item.icon ?? (helpItems.includes(item) ? CircleHelp : File);
    return (
      <button key={item.label} disabled={item.disabled} onClick={() => run(item)}>
        <Icon size={16} aria-hidden />
        {item.label.replace(/\.$/, '…')}
      </button>
    );
  };
  return (
    <div className="file-menu" data-editor-overlay {...presence}>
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
          {file.items.map(render)}
          {recent}
          {helpItems.length > 0 && (
            <>
              <h4>Help</h4>
              {helpItems.map(render)}
            </>
          )}
        </>
      )}
    </div>
  );
}

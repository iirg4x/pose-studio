import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WindowControls } from '../src/components/WindowControls';

function preload() {
  const ipcRenderer = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    invoke: vi.fn().mockResolvedValue({ maximized: false }),
  });
  const renderer: Pick<Window, 'studioDesktop'> = {};
  const contextBridge = {
    exposeInMainWorld: (key: string, value: unknown) => Object.assign(renderer, { [key]: value }),
  };
  runInNewContext(readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8'), {
    require: (id: string) => {
      if (id !== 'electron') throw new Error('Unexpected preload dependency: ' + id);
      return { contextBridge, ipcRenderer };
    },
  });
  vi.stubGlobal('window', renderer);
  return { desktop: renderer.studioDesktop!, ipcRenderer };
}

afterEach(() => vi.unstubAllGlobals());

describe('Desktop window controls', () => {
  it('shows the title bar buttons with the actual Electron preload', () => {
    const { desktop } = preload();
    expect(desktop.platform).toBe('desktop');
    const html = renderToStaticMarkup(createElement(WindowControls));
    for (const label of ['Minimize', 'Maximize', 'Close'])
      expect(html).toContain(`aria-label="${label}"`);
  });

  it.each(['web', 'android'])('omits desktop buttons on %s', (platform) => {
    vi.stubGlobal('window', { studioDesktop: { platform } });
    expect(renderToStaticMarkup(createElement(WindowControls))).toBe('');
  });

  it('forwards window actions and unsubscribes from maximize and restore events', async () => {
    const { desktop, ipcRenderer } = preload();
    for (const action of ['minimize', 'maximize', 'close'] as const) desktop.windowAction(action);
    expect(ipcRenderer.send.mock.calls).toEqual([
      ['studio:window', 'minimize'],
      ['studio:window', 'maximize'],
      ['studio:window', 'close'],
    ]);
    await desktop.status();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('studio:status');
    const listener = vi.fn();
    const unsubscribe = desktop.onWindowState(listener);
    ipcRenderer.emit('studio:window-state', {}, { maximized: true });
    ipcRenderer.emit('studio:window-state', {}, { maximized: false });
    unsubscribe();
    ipcRenderer.emit('studio:window-state', {}, { maximized: true });
    expect(listener.mock.calls).toEqual([[{ maximized: true }], [{ maximized: false }]]);
  });
});

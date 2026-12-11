import { expect, it, vi } from 'vitest';
import { findCommands } from '../src/components/CommandSearch';

const camera = { label: 'Player camera', checked: true, shortcut: 'Numpad 0', run: vi.fn() };
const preview = { label: 'Camera preview', disabled: true, run: vi.fn() };
const menus = [{ label: 'View', items: [camera, 'separator' as const, preview] }];

it('matches labels, categories and shortcuts in any order', () => {
  expect(findCommands(menus, '  CAMERA   view 0 ')).toEqual([{ group: 'View', item: camera }]);
  expect(findCommands(menus, 'missing')).toEqual([]);
});

it('keeps menu order and live command state without running actions', () => {
  const matches = findCommands(menus, 'cam');
  expect(matches.map((match) => match.item)).toEqual([camera, preview]);
  expect(matches[1].item).toBe(preview);
  expect(camera.run).not.toHaveBeenCalled();
  expect(preview.run).not.toHaveBeenCalled();
});

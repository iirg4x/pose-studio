import { expect, it } from 'vitest';
import { touchLayout } from '../src/platform/touchLayout';
it('recognizes touch tablets with a trackpad or desktop browser identity', () => {
  expect(touchLayout(false, 5, 1024, false, true)).toBe(true);
  expect(touchLayout(false, 5, 1080, true, true)).toBe(true);
  expect(touchLayout(true, 0, 1200, false, true)).toBe(true);
});
it('keeps narrow mouse-only browsers and large fine-pointer workstations in desktop mode', () => {
  expect(touchLayout(false, 0, 390, false, true)).toBe(false);
  expect(touchLayout(false, 0, 900, true, true)).toBe(false);
  expect(touchLayout(false, 10, 1200, false, true)).toBe(false);
});

it('ignores touch counts on a fine-pointer desktop with no touch pointer', () => {
  expect(touchLayout(false, 10, 900, false, false)).toBe(false);
  expect(touchLayout(false, 5, 1024, true, false)).toBe(true);
});

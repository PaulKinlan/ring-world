import { afterEach, assert, expect, it, vi } from 'vitest';
import { mountUi } from './mount.ts';
import { fakeApi } from './testing.ts';

const root = document.createElement('div');
function setup(width = 768, height = 432, craft = false) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  root.style.cssText = `position:relative;width:${width}px;height:${height}px`;
  document.body.append(root);
  const ui = mountUi(root, fakeApi(craft ? { setCraftTier: vi.fn() } : {}));
  cleanup = () => ui.destroy();
  return ui;
}
let cleanup: () => void;
afterEach(() => {
  cleanup();
  root.remove();
  root.replaceChildren();
  vi.useRealTimers();
});
function key(init: KeyboardEventInit = {}, type = 'keydown') {
  const event = new KeyboardEvent(type, {
    code: 'AltLeft',
    key: 'Alt',
    altKey: type === 'keydown',
    bubbles: true,
    cancelable: true,
    ...init,
  });
  (document.activeElement ?? document.body).dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
}
const peek = () => root.querySelector<HTMLElement>('.aw-shortcut-hints');
function hold() {
  key();
  vi.advanceTimersByTime(400);
}

it.each([
  [768, 432],
  [390, 844],
])('fits %i × %i without taking focus or handling Tab', (w, h) => {
  const ui = setup(w, h, true);
  const button = root.querySelector<HTMLButtonElement>('.aw-help-trigger');
  assert(button);
  button.focus();
  key();
  vi.advanceTimersByTime(100);
  expect(peek()).toBeNull();
  vi.advanceTimersByTime(300);
  expect(peek()?.textContent).toMatch(/W A S D.*Walk.*Run.*Fly.*Craft.*Survey.*Clean view.*Help/);
  expect(document.activeElement).toBe(button);
  ui.update({ mode: 'fly' });
  ui.flush();
  const strip = peek();
  assert(strip);
  expect(strip.textContent).toMatch(/Fly.*Speed.*PgUp PgDn ×10 \/ ÷10.*Walk/);
  expect(getComputedStyle(strip).pointerEvents).toBe('none');
  const bounds = root.getBoundingClientRect();
  for (const child of [strip, ...strip.children]) {
    const rect = child.getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(0);
    expect(
      rect.left >= bounds.left &&
        rect.right <= bounds.right &&
        rect.top >= bounds.top &&
        rect.bottom <= bounds.bottom,
    ).toBe(true);
  }
  key({ code: 'Tab', key: 'Tab' });
  expect(peek()).toBeNull();
  key({ repeat: true });
  vi.advanceTimersByTime(400);
  expect(peek()).toBeNull();
});

it('uses live resolved bindings, skips unavailable actions and dismisses on release', () => {
  setup();
  window.dispatchEvent(
    new CustomEvent('arcward:custom-bindings-change', {
      detail: { bindings: { moveForward: ['KeyZ'], survey: ['Pad2'], flyToggle: ['KeyY'] } },
    }),
  );
  hold();
  expect(peek()?.textContent).toMatch(/Z A S D.*Y.*Fly/);
  expect(peek()?.textContent).not.toMatch(/Survey|Craft/);
  key({}, 'keyup');
  expect(peek()).toBeNull();
  key();
  key({}, 'keyup');
  vi.advanceTimersByTime(400);
  expect(peek()).toBeNull();
});

it('ignores modifiers, AltGraph, composition and editing', () => {
  setup();
  for (const init of [
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { key: 'AltGraph' },
    { isComposing: true },
    { modifierAltGraph: true },
  ]) {
    key(init);
    vi.advanceTimersByTime(400);
    expect(peek()).toBeNull();
    key({}, 'keyup');
  }
  key({ code: 'KeyH', key: 'h', altKey: false, modifierAltGraph: true });
  expect(root.querySelector('.aw-clean')).toBeNull();
  key({ code: 'AltRight' });
  key({ code: 'KeyW', key: 'w' });
  vi.advanceTimersByTime(400);
  expect(peek()).toBeNull();
  key({}, 'keyup');
  const field = document.createElement('textarea');
  root.append(field);
  field.focus();
  hold();
  expect(peek()).toBeNull();
  expect(document.activeElement).toBe(field);
});

it('cancels pending and visible peeks across interruptions and remount', async () => {
  const ui = setup();
  hold();
  window.dispatchEvent(new Event('blur'));
  expect(peek()).toBeNull();
  hold();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(peek()).toBeNull();
  hold();
  const dialog = document.createElement('dialog');
  root.append(dialog);
  dialog.open = true;
  await Promise.resolve();
  expect(peek()).toBeNull();
  dialog.remove();
  hold();
  ui.toggleCleanView?.(true);
  expect(peek()).toBeNull();
  ui.toggleCleanView?.(false);
  key();
  ui.destroy();
  setup();
  vi.advanceTimersByTime(400);
  expect(peek()).toBeNull();
  hold();
  expect(root.querySelectorAll('.aw-shortcut-hints')).toHaveLength(1);
  cleanup();
  expect(peek()).toBeNull();
});

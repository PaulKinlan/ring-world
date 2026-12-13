import { afterEach, assert, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import {
  mountSidekickPanel,
  type SidekickPanelInput,
  type SidekickPanelOptions,
} from './index.ts';

const address = { ownerId: 'pilot', sidekick: 'pilot:1' };
const edit = {
  ...address,
  id: 'job',
  commandId: 'request',
  behaviour: { kind: 'terraform', area: '@target', shape: 'flatten', radiusM: 6 },
} as const;
const initial: SidekickPanelInput = {
  state: { ...address, mode: 'walk', status: 'idle', queue: [] },
  undoableTask: edit,
  handoff: { available: true, enabled: false },
};
const rail = document.createElement('div');
const opener = document.createElement('button');
opener.type = 'button';
opener.textContent = 'Sidekick';
const onRecall = vi.fn();
const onUndo = vi.fn();
const onHandoffChange = vi.fn();
function mount() {
  rail.style.cssText =
    'position:fixed;top:12px;right:12px;display:flex;flex-direction:column;align-items:flex-end;max-height:calc(100dvh - 24px);';
  rail.append(opener);
  document.body.append(rail);
  const options: SidekickPanelOptions = {
    rail,
    opener,
    initial,
    onRecall,
    onUndo,
    onHandoffChange,
  };
  const hud = mountSidekickPanel(options);
  afterEachCleanup.push(hud.dispose);
  return hud;
}
const afterEachCleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of afterEachCleanup.splice(0)) dispose();
  rail.remove();
  rail.className = '';
  vi.clearAllMocks();
});

it('supports keyboard control, confirmed consent, live updates and focus return', async () => {
  const hud = mount();
  opener.focus();
  await userEvent.keyboard('{Enter}');
  const dialog = rail.querySelector('dialog');
  assert(dialog?.open);
  const [close, recall, undo] = dialog.querySelectorAll('button');
  const toggle = dialog.querySelector('input');
  assert(toggle);
  expect(document.activeElement).toBe(close);
  await userEvent.keyboard('{Tab}{Enter}');
  expect(onRecall).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(recall);
  await userEvent.keyboard('{Tab} ');
  expect(onUndo).toHaveBeenCalledExactlyOnceWith('job');
  const status = dialog.querySelector('[role=status]');
  assert(status);
  const observer = new MutationObserver(() => {});
  observer.observe(status, { childList: true, subtree: true });
  hud.update({ ...initial, lastReply: '<img src=x onerror=alert(1)>' });
  expect(observer.takeRecords()).toEqual([]);
  observer.disconnect();
  expect(dialog.querySelector('img')).toBeNull();
  expect(dialog.textContent).toContain('<img src=x');
  expect(document.activeElement).toBe(undo);
  await userEvent.keyboard('{Tab} ');
  expect(onHandoffChange).toHaveBeenCalledExactlyOnceWith(true);
  expect(toggle.checked).toBe(false);
  hud.update({ ...initial, handoff: { available: true, enabled: true } });
  expect(toggle.checked).toBe(true);
  hud.update({ state: initial.state });
  expect(toggle.disabled).toBe(true);
  expect(undo?.disabled).toBe(true);
  expect(document.activeElement).toBe(recall);
  await userEvent.keyboard('{Escape}');
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it('leaves no duplicate controls or listeners after disposal and respects Clean View', () => {
  const hud = mount();
  rail.classList.add('aw-clean');
  opener.click();
  expect(rail.querySelector('dialog')?.open).toBe(false);
  rail.classList.remove('aw-clean');
  opener.click();
  hud.dispose();
  hud.dispose();
  expect(rail.childElementCount).toBe(1);
  expect(opener.hasAttribute('aria-controls')).toBe(false);
  mount();
  opener.click();
  expect(rail.querySelectorAll('dialog[open]')).toHaveLength(1);
  rail.querySelectorAll('button')[2]?.click();
  expect(onRecall).toHaveBeenCalledTimes(1);
});

it('keeps a long queue and long reply inside the phone viewport at double text size', async () => {
  const original = [window.innerWidth, window.innerHeight] as const;
  try {
    await page.viewport(390, 844);
    const hud = mount();
    rail.style.fontSize = '200%';
    const queue = Array.from({ length: 32 }, (_, i) => ({ ...edit, id: String(i) }));
    hud.update({
      ...initial,
      state: { ...initial.state, status: 'running', queue },
      lastReply: 'x'.repeat(600),
    });
    opener.click();
    const dialog = rail.querySelector('dialog');
    assert(dialog?.open);
    const rect = dialog.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(opener.getBoundingClientRect().bottom);
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(innerHeight);
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    expect(dialog.scrollHeight).toBeGreaterThan(dialog.clientHeight);
    expect(dialog.querySelectorAll('li')).toHaveLength(31);
  } finally {
    await page.viewport(...original);
  }
});

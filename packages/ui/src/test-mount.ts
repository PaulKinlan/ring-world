// Shared set-up for the browser tests: mount the overlay with a fake API and clean up.
import { afterEach } from 'vitest';
import { discoverPanels } from './discover.ts';
import { mountUi } from './mount.ts';
import { type FakeApi, fakeApi } from './testing.ts';
import type { UiApi, UiHandle } from './types.ts';

const live: { ui: UiHandle; root: HTMLElement }[] = [];

afterEach(() => {
  for (const { ui, root } of live.splice(0)) {
    ui.destroy();
    root.remove();
  }
});

export function mountFake(over: Partial<UiApi> = {}): {
  ui: UiHandle;
  api: FakeApi;
  root: HTMLElement;
  panel(id: string): HTMLElement;
} {
  const api = fakeApi(over);
  const root = document.createElement('div');
  root.style.cssText = 'position:relative;width:1280px;height:720px';
  document.body.append(root);
  const ui = mountUi(root, api, { panels: discoverPanels() });
  live.push({ ui, root });
  return {
    ui,
    api,
    root,
    panel(id) {
      const el = root.querySelector<HTMLElement>(`[data-panel="${id}"]`);
      if (!el) throw new Error(`no panel ${id}`);
      return el;
    },
  };
}

/** Fires an `input` event after setting a range's value, as a user drag does. */
export function slide(input: HTMLInputElement, value: number): void {
  input.value = String(value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

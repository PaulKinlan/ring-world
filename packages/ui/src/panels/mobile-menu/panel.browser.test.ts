// Real Chromium regression test verifying that the top-layer modal phone Menu sheet
// (`dialog.aw-sheet`) stays full `100dvh` height in both portrait (390x844) and landscape
// (844x390) even when live audio-caption pills, toasts, and banner pills are visible in the
// underlying canvas layer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mountUi } from '../../mount.ts';
import { fakeApi } from '../../testing.ts';
import type { UiHandle } from '../../types.ts';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

const realMatchMedia = window.matchMedia.bind(window);
function coarseMatchMedia(query: string): MediaQueryList {
  if (query.replace(/\s/g, '') === '(pointer:coarse)') {
    const fake = new EventTarget() as MediaQueryList;
    Object.defineProperties(fake, {
      matches: { get: () => true },
      media: { value: query },
    });
    return fake;
  }
  return realMatchMedia(query);
}

const live: { ui: UiHandle; root: HTMLElement; extras: HTMLElement[] }[] = [];

beforeEach(() => {
  window.matchMedia = coarseMatchMedia as typeof window.matchMedia;
});

afterEach(async () => {
  for (const { ui, root, extras } of live.splice(0)) {
    ui.destroy();
    root.remove();
    for (const el of extras) el.remove();
  }
  window.matchMedia = realMatchMedia;
  await page.viewport(1280, 720);
});

async function assertFullHeightSheet(width: number, height: number): Promise<void> {
  await page.viewport(width, height);
  const root = document.createElement('div');
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
  document.body.append(root);

  const api = fakeApi({
    dev: true,
    mobileLayout: true,
    storage: memoryStorage(),
    telemetry: true,
    gpc: false,
  });
  const ui = mountUi(root, api);

  // Simulate worst-case concurrent underlying canvas overlays:
  // active toast, 2 audio-caption pills, O'Neill pill, and first-light banner.
  const toastEl = root.querySelector<HTMLElement>('.aw-toast');
  if (toastEl) {
    toastEl.textContent = 'Link copied';
    toastEl.classList.add('aw-show');
  }
  const captionsPanel = root.querySelector<HTMLElement>('[data-panel="audio-captions"]');
  const extras: HTMLElement[] = [];
  if (captionsPanel) {
    captionsPanel.hidden = false;
    for (const label of ['Arch horizon chord', 'Canopy breeze']) {
      const pill = document.createElement('div');
      pill.className = 'aw-cap-pill';
      pill.textContent = label;
      captionsPanel.append(pill);
      extras.push(pill);
    }
  }
  for (const cls of ['aw-oneill-pill', 'aw-first-light']) {
    const el = document.createElement('div');
    el.className = cls;
    document.body.append(el);
    extras.push(el);
  }
  live.push({ ui, root, extras });

  await vi.waitFor(() => {
    expect(root.querySelector('.aw-menu-btn')).not.toBeNull();
    expect(root.querySelector('dialog.aw-sheet')).not.toBeNull();
  });
  const menuBtn = root.querySelector<HTMLButtonElement>('.aw-menu-btn');
  const sheet = root.querySelector<HTMLDialogElement>('dialog.aw-sheet');
  expect(menuBtn).not.toBeNull();
  expect(sheet).not.toBeNull();

  menuBtn?.click();
  expect(sheet?.open).toBe(true);

  const sheetRect = sheet?.getBoundingClientRect();
  const bodyEl = sheet?.querySelector<HTMLElement>('.aw-sheet-body');
  const bodyRect = bodyEl?.getBoundingClientRect();
  expect(sheetRect).toBeDefined();
  expect(bodyRect).toBeDefined();

  // Sheet must cover the full viewport height (within 2px tolerance), never chopped by 196-328px.
  expect(Math.round(sheetRect?.height ?? 0)).toBeGreaterThanOrEqual(height - 2);
  expect(Math.round(sheetRect?.bottom ?? 0)).toBeGreaterThanOrEqual(height - 2);
  expect(Math.round(bodyRect?.height ?? 0)).toBeGreaterThanOrEqual(height - 90);
}

describe('mobile-menu/panel full-100dvh modal sheet (real Chromium)', () => {
  it('keeps dialog.aw-sheet full 844px height in portrait 390x844 with active captions, toast, and banners', async () => {
    await assertFullHeightSheet(390, 844);
  });

  it('keeps dialog.aw-sheet full 390px height in landscape 844x390 with active captions, toast, and banners', async () => {
    await assertFullHeightSheet(844, 390);
  });

  it('wraps Tab and Shift+Tab focus cleanly inside dialog.aw-sheet (#5290)', async () => {
    await page.viewport(390, 844);
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.append(root);
    const ui = mountUi(root, fakeApi({ dev: true, mobileLayout: true, storage: memoryStorage() }));
    live.push({ ui, root, extras: [] });

    await vi.waitFor(() => {
      expect(root.querySelector('.aw-menu-btn')).not.toBeNull();
      expect(root.querySelector('dialog.aw-sheet')).not.toBeNull();
    });
    const menuBtn = root.querySelector<HTMLButtonElement>('.aw-menu-btn');
    const sheet = root.querySelector<HTMLDialogElement>('dialog.aw-sheet');
    expect(menuBtn && sheet).toBeTruthy();
    menuBtn?.click();
    expect(sheet?.open).toBe(true);

    const focusables = [
      ...(sheet?.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ) ?? []),
    ].filter(
      (n) =>
        !n.hidden &&
        n.closest('[hidden]') === null &&
        n.tabIndex >= 0 &&
        getComputedStyle(n).display !== 'none',
    );
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    expect(first && last && first !== last).toBe(true);

    last?.focus();
    sheet?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(first);

    sheet?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(last);
  });
});

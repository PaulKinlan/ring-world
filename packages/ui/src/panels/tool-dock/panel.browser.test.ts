import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { mountFake } from '../../test-mount.ts';
import { TOOL_DOCK_STYLE_ID } from './panel.ts';
import {
  TOOL_DOCK_ACTION_EVENT,
  TOOL_DOCK_EVENT,
  type ToolDockActionDetail,
  type ToolDockDetail,
} from './types.ts';

function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
    const c = Number(v) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('tool-dock panel', () => {
  it('stays dormant until activated, opens on / with guards, filters & invokes via keyboard, and restores focus', async () => {
    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const { panel, ui } = mountFake({ exitPointerLock, releaseGameInput });
    const el = panel('tool-dock');

    // Dormant by default: hidden, 0 children, no style injected.
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.getElementById(TOOL_DOCK_STYLE_ID)).toBeNull();

    // Activate via TOOL_DOCK_EVENT.
    const detail: ToolDockDetail = {
      active: true,
      items: [
        {
          id: 'photo-mode',
          label: 'Photo Mode',
          description: 'Freeze sun & capture screenshots',
          category: 'craft',
          shortcut: 'P',
          flag: 'photo-mode',
          active: true,
        },
        {
          id: 'cairns',
          label: 'Signal Cairns',
          description: 'Place stone markers',
          category: 'build',
          flag: 'cairns',
          active: false,
        },
      ],
    };
    document.dispatchEvent(new CustomEvent(TOOL_DOCK_EVENT, { detail }));
    expect(el.hidden).toBe(false);
    expect(document.getElementById(TOOL_DOCK_STYLE_ID)).not.toBeNull();

    const openBtn = el.querySelector<HTMLButtonElement>('.aw-tooldock-open') as HTMLButtonElement;
    const dialog = el.querySelector<HTMLDialogElement>(
      'dialog.aw-tooldock-dialog',
    ) as HTMLDialogElement;
    expect(openBtn).not.toBeNull();
    expect(dialog.open).toBe(false);

    // WCAG 2.2 AA contrast >= 4.5:1 on trigger button.
    const openCs = getComputedStyle(openBtn);
    expect(contrastRatio(openCs.color, openCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

    // `/` inside an editable input must NOT open the dock.
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Slash', key: '/', bubbles: true }));
    expect(dialog.open).toBe(false);
    input.remove();

    // `/` in Clean View must NOT open the dock.
    ui.toggleCleanView?.(true);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Slash', key: '/', bubbles: true }),
    );
    expect(dialog.open).toBe(false);
    ui.toggleCleanView?.(false);

    // `/` outside inputs opens modal dialog, exits pointer lock, releases input, and focuses search.
    openBtn.focus();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Slash', key: '/', bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(dialog.open).toBe(true));
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);
    const search = dialog.querySelector<HTMLInputElement>(
      '.aw-tooldock-search',
    ) as HTMLInputElement;
    expect(document.activeElement).toBe(search);

    // Unfiltered mixed-category ordering + ArrowDown/Enter + filtered Enter invocation.
    const actions: ToolDockActionDetail[] = [];
    const onAction = (e: Event) => actions.push((e as CustomEvent<ToolDockActionDetail>).detail);
    document.addEventListener(TOOL_DOCK_ACTION_EVENT, onAction);
    try {
      // Photo Mode ('craft') is input index 0, Signal Cairns ('build') renders visually FIRST ->
      // visual row 0 data-selected="true" and Enter MUST both invoke 'cairns'!
      expect(
        dialog.querySelector<HTMLButtonElement>('.aw-tooldock-item[data-selected="true"]')?.dataset
          .toolId,
      ).toBe('cairns');
      search.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(dialog.open).toBe(false);
      expect(actions).toEqual([{ id: 'cairns', flag: 'cairns', active: false }]);

      // Re-open, press ArrowDown -> visual row 1 ('photo-mode'), Enter invokes 'photo-mode'.
      openBtn.click();
      await vi.waitFor(() => expect(dialog.open).toBe(true));
      search.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowDown',
          code: 'ArrowDown',
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(
        dialog.querySelector<HTMLButtonElement>('.aw-tooldock-item[data-selected="true"]')?.dataset
          .toolId,
      ).toBe('photo-mode');
      search.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);
      expect(actions).toEqual([
        { id: 'cairns', flag: 'cairns', active: false },
        { id: 'photo-mode', flag: 'photo-mode', active: true },
      ]);
    } finally {
      document.removeEventListener(TOOL_DOCK_ACTION_EVENT, onAction);
    }

    // Deactivating returns panel cleanly to dormant state and removes style.
    document.dispatchEvent(
      new CustomEvent(TOOL_DOCK_EVENT, { detail: { active: false, items: [] } }),
    );
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.getElementById(TOOL_DOCK_STYLE_ID)).toBeNull();
  });

  it('keeps dialog.aw-tooldock-dialog full calc(100dvh - 36px) height at 844x390 landscape even with captions, toast, and banners', async () => {
    await page.viewport(844, 390);
    const extras: HTMLElement[] = [];
    const { panel, root, ui } = mountFake();
    try {
      const toastEl = root.querySelector<HTMLElement>('.aw-toast');
      if (toastEl) {
        toastEl.textContent = 'Tool opened';
        toastEl.classList.add('aw-show');
      }
      const captions = root.querySelector<HTMLElement>('[data-panel="audio-captions"]');
      if (captions) {
        captions.hidden = false;
        for (const text of ['Arch horizon chord', 'Canopy breeze']) {
          const pill = document.createElement('div');
          pill.className = 'aw-cap-pill';
          pill.textContent = text;
          captions.append(pill);
          extras.push(pill);
        }
      }
      for (const cls of ['aw-oneill-pill', 'aw-first-light']) {
        const extra = document.createElement('div');
        extra.className = cls;
        document.body.append(extra);
        extras.push(extra);
      }

      document.dispatchEvent(
        new CustomEvent<ToolDockDetail>(TOOL_DOCK_EVENT, {
          detail: {
            active: true,
            open: true,
            items: Array.from({ length: 12 }, (_, i) => ({
              id: `tool-${i}`,
              label: `Tool ${i}`,
              description: `Longer description for tool ${i}`,
              category: 'explore',
              active: i % 2 === 0,
            })),
          },
        }),
      );

      const dialog = panel('tool-dock').querySelector<HTMLDialogElement>(
        'dialog.aw-tooldock-dialog',
      );
      await vi.waitFor(() => expect(dialog?.open).toBe(true));
      expect(getComputedStyle(dialog as Element).maxHeight).toBe('354px');
      const rect = dialog?.getBoundingClientRect();
      expect(Math.round(rect?.height ?? 0)).toBeGreaterThanOrEqual(340);
    } finally {
      ui.destroy();
      for (const extra of extras) extra.remove();
      await page.viewport(1280, 720);
    }
  });

  it.each([
    [844, 390, 1],
    [390, 844, 1],
    [390, 844, 2],
  ])(
    'keeps the filter, Close and wrapped selection visible at %i×%i scale %i',
    async (w, h, scale) => {
      await page.viewport(w, h);
      const { panel, root, ui } = mountFake();
      root.querySelector<HTMLElement>('.aw-ui')?.style.setProperty('--aw-scale', String(scale));
      const el = panel('tool-dock');
      const items = Array.from({ length: 32 }, (_, i) => ({
        id: `map-${i}`,
        label: `Map layer ${i}`,
        description: 'Show landmarks, survey callouts and navigation hints.',
        category: i < 16 ? ('explore' as const) : ('settings' as const),
        shortcut: 'Alt+Shift+F',
        active: true,
      }));
      try {
        document.dispatchEvent(
          new CustomEvent<ToolDockDetail>(TOOL_DOCK_EVENT, {
            detail: { active: true, open: true, items },
          }),
        );
        const dialog = el.querySelector('dialog') as HTMLDialogElement;
        await vi.waitFor(() => expect(dialog.open).toBe(true));
        const search = dialog.querySelector('input') as HTMLInputElement;
        const close = dialog.querySelector('button') as HTMLButtonElement;
        const first = dialog.querySelector('[data-tool-id="map-0"]');
        const press = (key: string) =>
          search.dispatchEvent(
            new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
          );
        const checkVisible = async (id: string) => {
          // Allow the browser to replace off-screen size estimates with wrapped heights.
          for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
          const selected = dialog.querySelector('[data-selected="true"]') as HTMLElement;
          expect(selected.dataset.toolId).toBe(id);
          const bounds = dialog.getBoundingClientRect();
          expect(close.getBoundingClientRect().top).toBeGreaterThanOrEqual(bounds.top);
          expect(search.getBoundingClientRect().top).toBeGreaterThanOrEqual(bounds.top);
          expect(selected.getBoundingClientRect().top).toBeGreaterThanOrEqual(
            search.getBoundingClientRect().bottom,
          );
          expect(selected.getBoundingClientRect().bottom).toBeLessThanOrEqual(bounds.bottom);
          expect(document.activeElement).toBe(search);
        };
        press('ArrowUp');
        await checkVisible('map-31');
        expect(dialog.querySelector('[role="status"]')?.textContent).toBe('Map layer 31, 32 of 32');
        expect(dialog.querySelector('[data-tool-id="map-0"]')).toBe(first);
        press('ArrowDown');
        await checkVisible('map-0');
        press('ArrowUp');
        search.value = 'layer';
        search.dispatchEvent(new Event('input'));
        await checkVisible('map-0');
        search.value = 'missing';
        search.dispatchEvent(new Event('input'));
        expect(dialog.querySelector('[role="status"]')?.textContent).toMatch(/no matching/i);
        press('Enter');
        expect(dialog.open).toBe(true);
        search.value = '';
        search.dispatchEvent(new Event('input'));
        press('ArrowUp');
        press('Escape');
        el.querySelector<HTMLButtonElement>('.aw-tooldock-open')?.click();
        await checkVisible('map-0');
      } finally {
        ui.destroy();
        await page.viewport(1280, 720);
      }
    },
  );

  it('fits 390x844 without horizontal overflow, preserves item focus on live updates, scrolls ArrowDown, traps Tab, and closes search on Escape (#5283)', async () => {
    await page.viewport(390, 844);
    const { panel, ui } = mountFake();
    const el = panel('tool-dock');
    const items = Array.from({ length: 14 }, (_, i) => ({
      id: `tool-${i}`,
      label: `Extended Ring Feature Tool ${i}`,
      description: `Detailed controls description for feature ${i} without clipping`,
      category: 'explore' as const,
      shortcut: `Alt+Shift+${i}`,
      flag: `long-feature-flag-name-${i}`,
      active: i % 2 === 0,
    }));
    try {
      document.dispatchEvent(
        new CustomEvent<ToolDockDetail>(TOOL_DOCK_EVENT, {
          detail: { active: true, open: true, items },
        }),
      );
      const openBtn = el.querySelector<HTMLButtonElement>('.aw-tooldock-open');
      const dialog = el.querySelector<HTMLDialogElement>('dialog.aw-tooldock-dialog');
      await vi.waitFor(() => expect(dialog?.open).toBe(true));
      const list = el.querySelector<HTMLElement>('.aw-tooldock-list');
      const search = el.querySelector<HTMLInputElement>('.aw-tooldock-search');
      expect(dialog && dialog.scrollWidth <= dialog.clientWidth).toBe(true);
      expect(list && list.scrollWidth <= list.clientWidth).toBe(true);

      // Focus on an item survives live TOOL_DOCK_EVENT re-renders.
      const second = el.querySelector<HTMLButtonElement>('[data-tool-id="tool-1"]');
      second?.focus();
      expect(document.activeElement).toBe(second);
      document.dispatchEvent(
        new CustomEvent<ToolDockDetail>(TOOL_DOCK_EVENT, {
          detail: {
            active: true,
            items: items.map((it, idx) => (idx === 1 ? { ...it, active: true } : it)),
          },
        }),
      );
      const rerenderedSecond = el.querySelector<HTMLButtonElement>('[data-tool-id="tool-1"]');
      expect(document.activeElement).toBe(rerenderedSecond);
      expect(rerenderedSecond).not.toBe(second);

      // Tab / Shift+Tab wraps cleanly inside dialog.
      const focusables = [
        ...(dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ) ?? []),
      ].filter((node) => !node.hidden && node.closest('[hidden]') === null && node.tabIndex >= 0);
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      expect(first && last && first !== last).toBe(true);
      last?.focus();
      dialog?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      );
      expect(document.activeElement).toBe(first);
      dialog?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(document.activeElement).toBe(last);

      // ArrowDown brings lower items into view and Escape from populated search input closes + restores trigger focus.
      if (search) {
        search.focus();
        for (let step = 0; step < 10; step++) {
          search.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }),
          );
        }
        const selected = el.querySelector<HTMLElement>('.aw-tooldock-item[data-selected="true"]');
        if (selected && list) {
          const sRect = selected.getBoundingClientRect();
          const lRect = list.getBoundingClientRect();
          expect(Math.round(sRect.bottom)).toBeLessThanOrEqual(Math.round(lRect.bottom) + 2);
        }
        search.value = 'tool';
        search.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      expect(dialog?.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);
    } finally {
      ui.destroy();
      await page.viewport(1280, 720);
    }
  });
});

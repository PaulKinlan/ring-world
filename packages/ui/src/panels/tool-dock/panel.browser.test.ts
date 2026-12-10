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
  it('stays dormant until activated, opens on / with guards, filters & invokes via keyboard, and restores focus', () => {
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
    expect(dialog.open).toBe(true);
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
      expect(dialog.open).toBe(true);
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
      expect(dialog?.open).toBe(true);
      expect(getComputedStyle(dialog as Element).maxHeight).toBe('354px');
      const rect = dialog?.getBoundingClientRect();
      expect(Math.round(rect?.height ?? 0)).toBeGreaterThanOrEqual(340);
    } finally {
      ui.destroy();
      for (const extra of extras) extra.remove();
      await page.viewport(1280, 720);
    }
  });
});

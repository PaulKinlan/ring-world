import { describe, expect, it, vi } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { WORLD_LAB_STYLE_ID } from './panel.ts';
import {
  WORLD_LAB_APPLY_EVENT,
  WORLD_LAB_EVENT,
  type WorldLabApplyDetail,
  type WorldLabDetail,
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

describe('world-lab panel', () => {
  it('stays dormant until activated, opens on Alt+Shift+0 with guards, switches presets/bands/generators, and launches', async () => {
    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const { panel, ui } = mountFake({ exitPointerLock, releaseGameInput });
    const el = panel('world-lab');

    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.getElementById(WORLD_LAB_STYLE_ID)).toBeNull();

    const detail: WorldLabDetail = {
      active: true,
      currentHref: 'https://arcward.app/w/brightwater?flags=world-lab',
      selection: { preset: 'open-ring', ends: 'rim', bands: 1, generator: 'ring-v1' },
    };
    document.dispatchEvent(new CustomEvent(WORLD_LAB_EVENT, { detail }));
    expect(el.hidden).toBe(false);
    expect(document.getElementById(WORLD_LAB_STYLE_ID)).not.toBeNull();

    const openBtn = el.querySelector<HTMLButtonElement>('.aw-worldlab-open') as HTMLButtonElement;
    const dialog = el.querySelector<HTMLDialogElement>(
      'dialog.aw-worldlab-dialog',
    ) as HTMLDialogElement;
    expect(openBtn).not.toBeNull();
    expect(openBtn.getAttribute('aria-keyshortcuts')).toBe('Alt+Shift+0');
    expect(dialog.open).toBe(false);

    const openCs = getComputedStyle(openBtn);
    expect(contrastRatio(openCs.color, openCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

    // Clean View blocks Alt+Shift+0.
    ui.toggleCleanView?.(true);
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);
    ui.toggleCleanView?.(false);

    // Legacy Alt+Shift+W does NOT collide with Starwell Beams; ignored here.
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyW',
        key: 'W',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);

    // Visible [aria-modal="true"] blocks Alt+Shift+0.
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.append(modal);
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);
    modal.remove();

    // Alt+Shift+0 opens modal dialog, exits pointer lock, and releases input.
    openBtn.focus();
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Native dialog.close() fires 'close' asynchronously -> syncs aria-expanded="false" and restores focus.
    const closed = new Promise<void>((resolve) => {
      dialog.addEventListener('close', () => resolve(), { once: true });
    });
    dialog.close();
    await closed;
    expect(dialog.open).toBe(false);
    expect(openBtn.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(openBtn);

    // Re-open with Alt+Shift+0 for interactive preset/band switching.
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(true);

    // Open Ring disables cylinder band buttons initially.
    const band6Btn = dialog.querySelector<HTMLButtonElement>(
      'button[data-bands="6"]',
    ) as HTMLButtonElement;
    expect(band6Btn.disabled).toBe(true);

    // Selecting Island Three enables bands and sets ends=caps & oneill-habitat-v1.
    const islandBtn = dialog.querySelector<HTMLButtonElement>(
      'button[data-preset="island-three"]',
    ) as HTMLButtonElement;
    islandBtn.click();
    expect(band6Btn.disabled).toBe(false);
    const urlPreview = dialog.querySelector<HTMLElement>('.aw-worldlab-url') as HTMLElement;
    expect(urlPreview.textContent).toContain('ends=caps');
    expect(urlPreview.textContent).toContain('gen=oneill-habitat-v1');
    expect(urlPreview.textContent).toContain('oneill-cylinder');

    // Toggling Option B (bands=6) switches generator to oneill-banded-v1.
    band6Btn.click();
    expect(urlPreview.textContent).toContain('bands=6');
    expect(urlPreview.textContent).toContain('gen=oneill-banded-v1');

    // Launch dispatches WORLD_LAB_APPLY_EVENT, closes dialog, and restores focus.
    const applied: WorldLabApplyDetail[] = [];
    const onApply = (e: Event) => applied.push((e as CustomEvent<WorldLabApplyDetail>).detail);
    document.addEventListener(WORLD_LAB_APPLY_EVENT, onApply);
    try {
      dialog.querySelector<HTMLButtonElement>('button[data-action="launch"]')?.click();
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);
      expect(applied).toHaveLength(1);
      expect(applied[0]?.selection).toEqual({
        preset: 'island-three',
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
      });
      expect(applied[0]?.url).toContain('/w/brightwater?');
      expect(applied[0]?.url).toContain('ends=caps');
      expect(applied[0]?.url).toContain('bands=6');
    } finally {
      document.removeEventListener(WORLD_LAB_APPLY_EVENT, onApply);
    }

    // Deactivating clears DOM & removes ref-counted style cleanly.
    document.dispatchEvent(new CustomEvent(WORLD_LAB_EVENT, { detail: { active: false } }));
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
    expect(document.getElementById(WORLD_LAB_STYLE_ID)).toBeNull();
  });
});

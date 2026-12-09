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
  it('stays dormant until activated, opens on Alt+Shift+W with guards, switches presets/bands/generators, and launches', () => {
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
    expect(dialog.open).toBe(false);

    const openCs = getComputedStyle(openBtn);
    expect(contrastRatio(openCs.color, openCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

    // Clean View blocks Alt+Shift+W.
    ui.toggleCleanView?.(true);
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
    ui.toggleCleanView?.(false);

    // Alt+Shift+W opens modal dialog, exits pointer lock, and releases input.
    openBtn.focus();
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
    expect(dialog.open).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Open Ring disables cylinder band buttons and hides rotational physics readout initially.
    const band6Btn = dialog.querySelector<HTMLButtonElement>(
      'button[data-bands="6"]',
    ) as HTMLButtonElement;
    const physicsSection = dialog.querySelector<HTMLElement>(
      '[data-section="cylinder-physics"]',
    ) as HTMLElement;
    expect(band6Btn.disabled).toBe(true);
    expect(physicsSection.hidden).toBe(true);

    // All 5 pluggable world generators are selectable in the <select>.
    const genOptions = [
      ...dialog.querySelectorAll<HTMLOptionElement>('.aw-worldlab-select option'),
    ].map((o) => o.value);
    expect(genOptions).toEqual([
      'ring-v1',
      'oneill-habitat-v1',
      'oneill-banded-v1',
      'archipelago-v1',
      'canyon-rift-v1',
    ]);

    // 1-click Island Three · Banded preset selects ends=caps, bands=6, oneill-banded-v1 & shows physics!
    const bandedBtn = dialog.querySelector<HTMLButtonElement>(
      'button[data-preset="island-three-banded"]',
    ) as HTMLButtonElement;
    bandedBtn.click();
    expect(band6Btn.disabled).toBe(false);
    expect(band6Btn.getAttribute('aria-pressed')).toBe('true');
    expect(physicsSection.hidden).toBe(false);
    expect(physicsSection.querySelector('[data-metric="gravity"]')?.textContent).toBe('1.00 g');
    expect(physicsSection.querySelector('[data-metric="diameter"]')?.textContent).toBe('6.4 km');
    expect(physicsSection.querySelector('[data-metric="zero-g"]')?.textContent).toBe('3.20 km');

    // WCAG 2.2 AA contrast on cylinder physics readout.
    const physicsBox = physicsSection.querySelector<HTMLElement>(
      '.aw-worldlab-physics',
    ) as HTMLElement;
    const metricVal = physicsSection.querySelector<HTMLElement>(
      '[data-metric="gravity"]',
    ) as HTMLElement;
    expect(
      contrastRatio(
        getComputedStyle(metricVal).color,
        getComputedStyle(physicsBox).backgroundColor,
      ),
    ).toBeGreaterThanOrEqual(4.5);

    const urlPreview = dialog.querySelector<HTMLElement>('.aw-worldlab-url') as HTMLElement;
    expect(urlPreview.textContent).toContain('ends=caps');
    expect(urlPreview.textContent).toContain('bands=6');
    expect(urlPreview.textContent).toContain('gen=oneill-banded-v1');
    expect(urlPreview.textContent).toContain('oneill-cylinder');

    // Capture-phase Escape closes dialog cleanly and restores focus.
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(openBtn);

    // Re-open via trigger button and launch.
    openBtn.click();
    expect(dialog.open).toBe(true);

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
        preset: 'island-three-banded',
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

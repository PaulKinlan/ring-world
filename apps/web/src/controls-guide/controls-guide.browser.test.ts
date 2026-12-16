import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import { CONTROLS_A11Y_CHANGE_EVENT, CONTROLS_A11Y_STORAGE_KEY } from './bindings.ts';
import {
  attachControlsGuide,
  CONTROLS_GUIDE_DIALOG_CLASS,
  CONTROLS_GUIDE_STYLE_ID,
  CONTROLS_GUIDE_TRIGGER_CLASS,
  type ControlsGuideHandle,
} from './boot.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('controls-guide Chromium', () => {
  let activeHandle: ControlsGuideHandle | null = null;
  const extras: HTMLElement[] = [];

  afterEach(() => {
    activeHandle?.stop();
    activeHandle = null;
    while (extras.length > 0) extras.pop()?.remove();
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
    try {
      window.localStorage.removeItem(CONTROLS_A11Y_STORAGE_KEY);
    } catch {
      // Ignore storage guard.
    }
  });

  it('returns focus after keyboard exit and reports disabled commands in search', () => {
    const canvas = document.createElement('canvas');
    canvas.tabIndex = 0;
    extras.push(canvas);
    document.body.append(canvas);
    canvas.focus();
    const app = {
      flags: ['controls-guide', 'no-photo-mode'],
      readCurrentView: () => ({ mode: 'walk' }),
    } as unknown as App;
    activeHandle = attachControlsGuide(app, { initialMode: 'keyboard' });
    canvas.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Slash',
        key: '¿',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    const search = document.querySelector<HTMLInputElement>('.aw-cg-search-input');
    expect(search).toBeTruthy();
    search?.focus();
    const sheet = activeHandle.getCheatSheetMarkdown();
    expect(sheet).toContain('Disabled: photo-mode');
    expect(sheet).toContain('Live Presence & Privacy');
    expect(sheet).not.toContain('Disabled: live-presence');
    activeHandle.setFilterQuery('autopilot');
    expect(activeHandle.getCheatSheetMarkdown()).toContain('Disabled: flight-autopilot');
    const pressEscape = (isComposing = false) =>
      search?.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Escape',
          key: 'Escape',
          isComposing,
          bubbles: true,
          cancelable: true,
        }),
      );
    pressEscape(true);
    expect(activeHandle.getFilterQuery()).toBe('autopilot');
    pressEscape();
    expect(activeHandle.getFilterQuery()).toBe('');
    pressEscape();
    expect(document.activeElement).toBe(canvas);
  });

  it('opens on ? (Shift+/), ignores typing inside inputs, adapts live to one-handed presets & modes, passes WCAG AA, closes on Escape/backdrop, and cleans up on stop', async () => {
    const exitPointerLock = vi.fn();
    const copied: string[] = [];
    const app = { exitPointerLock } as unknown as App;
    activeHandle = attachControlsGuide(app, {
      initialMode: 'keyboard',
      copyText: async (text) => {
        copied.push(text);
      },
    });

    const trigger = document.querySelector<HTMLButtonElement>(
      `button.${CONTROLS_GUIDE_TRIGGER_CLASS}`,
    );
    const dialog = document.querySelector<HTMLDialogElement>(
      `dialog.${CONTROLS_GUIDE_DIALOG_CLASS}`,
    );
    expect(trigger).toBeTruthy();
    expect(dialog).toBeTruthy();
    expect(dialog?.open).toBe(false);

    // WCAG 2.2 AA contrast on trigger pill and non-overlap against bottom-center audio captions
    // (living-explore default bundle) and top-center 240px compass tape.
    if (trigger) {
      const st = getComputedStyle(trigger);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      const mockCaptions = document.createElement('div');
      mockCaptions.setAttribute('data-panel', 'audio-captions');
      mockCaptions.style.cssText =
        'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);width:220px;height:64px;';
      document.body.appendChild(mockCaptions);
      extras.push(mockCaptions);

      const mockCompass = document.createElement('div');
      mockCompass.setAttribute('data-panel', 'compass');
      mockCompass.style.cssText =
        'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:240px;height:40px;';
      document.body.appendChild(mockCompass);
      extras.push(mockCompass);

      const tRect = trigger.getBoundingClientRect();
      const capRect = mockCaptions.getBoundingClientRect();
      const cmpRect = mockCompass.getBoundingClientRect();
      expect(tRect.bottom).toBeLessThan(capRect.top);
      if (window.innerWidth > 720) {
        expect(tRect.left).toBeGreaterThanOrEqual(cmpRect.right);
      }
    }

    // Typing ? while focused inside an <input> must NOT open the guide.
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    extras.push(input);
    input.focus();
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '?',
        code: 'Slash',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog?.open).toBe(false);
    input.blur();

    // Pressing ? outside inputs opens the modal dialog and exits pointer lock.
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '?',
        code: 'Slash',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog?.open).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledOnce();

    // WCAG 2.2 AA contrast on active mode button & keycap inside the open dialog.
    const activeModeBtn = dialog?.querySelector<HTMLButtonElement>(
      'button.aw-cg-mode-btn[aria-pressed="true"]',
    );
    expect(activeModeBtn).toBeTruthy();
    if (activeModeBtn) {
      const st = getComputedStyle(activeModeBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    const kbd = dialog?.querySelector<HTMLElement>('kbd.aw-cg-kbd');
    expect(kbd).toBeTruthy();
    if (kbd) {
      const st = getComputedStyle(kbd);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Live a11y-settings-change adapts bindings to Left-Hand + Toggle Sprint/Survey immediately.
    document.dispatchEvent(
      new CustomEvent(CONTROLS_A11Y_CHANGE_EVENT, {
        detail: { oneHandedPreset: 'left-hand', holdToToggleInput: true },
      }),
    );
    expect(dialog?.textContent).toContain('Preset: Left-Hand · Sprint/Survey: Toggle');
    // A preference alone does not remap input (#6933).
    expect(dialog?.textContent).toContain('Drag Trackpad');
    expect(dialog?.textContent).toContain('Toggle E');
    expect(dialog?.textContent).toContain('Toggle Shift');

    // Verify all 4 categorized sections & all Alt+Shift+0..9 + Alt+Shift+N shortcuts render cleanly.
    const groups = Array.from(dialog?.querySelectorAll<HTMLElement>('section[data-group]') ?? []);
    expect(groups.map((g) => g.getAttribute('data-group'))).toEqual([
      'movement-flight',
      'world-oneill',
      'navigation-tools',
      'photo-audio-ai',
    ]);
    for (const hk of [
      'Alt+Shift+=',
      'Alt+Shift+0',
      'Alt+Shift+5',
      'Alt+Shift+9',
      'Alt+Shift+L',
      'Alt+Shift+X',
      'Alt+Shift+G',
      'Alt+Shift+N',
    ]) {
      expect(dialog?.textContent).toContain(localizeShortcutLabel(hk));
    }

    // Input-Device Filter Pills (`All | Keyboard | Mouse & Trackpad | Gamepad`) & 1-click Copy Cheat Sheet with WCAG AA contrast.
    const mouseFilterBtn = dialog?.querySelector<HTMLButtonElement>(
      'button.aw-cg-device-filter[data-device-filter="mouse"]',
    );
    const allFilterBtn = dialog?.querySelector<HTMLButtonElement>(
      'button.aw-cg-device-filter[data-device-filter="all"]',
    );
    const copyCheatBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-action="copy-cheat-sheet"]',
    );
    const copyStatus = dialog?.querySelector<HTMLElement>('[data-cg-copy-status]');
    expect(mouseFilterBtn).toBeTruthy();
    expect(copyCheatBtn).toBeTruthy();
    expect(copyStatus?.getAttribute('aria-live')).toBe('polite');

    mouseFilterBtn?.click();
    expect(mouseFilterBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(allFilterBtn?.getAttribute('aria-pressed')).toBe('false');
    if (mouseFilterBtn) {
      const mCs = getComputedStyle(mouseFilterBtn);
      expect(contrastRatio(mCs.color, mCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    if (copyCheatBtn) {
      const cCs = getComputedStyle(copyCheatBtn);
      expect(contrastRatio(cCs.color, cCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    copyCheatBtn?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain('# Arcward Controls Cheat Sheet');
    expect(copied[0]).toContain('Mouse & Trackpad');
    expect(copyStatus?.textContent).toBe('Copied Markdown cheat sheet');

    allFilterBtn?.click();
    expect(allFilterBtn?.getAttribute('aria-pressed')).toBe('true');

    // Live filter searchbox + WCAG AA contrast + Clear button + Escape clearing filter before closing.
    const searchInput = dialog?.querySelector<HTMLInputElement>('input[role="searchbox"]');
    const searchCount = dialog?.querySelector<HTMLElement>('.aw-cg-search-count');
    const searchClear = dialog?.querySelector<HTMLButtonElement>('button.aw-cg-search-clear');
    expect(searchInput).toBeTruthy();
    expect(searchCount?.getAttribute('aria-live')).toBe('polite');
    expect(searchClear?.hidden).toBe(true);

    if (searchInput) {
      const inCs = getComputedStyle(searchInput);
      expect(contrastRatio(inCs.color, inCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      searchInput.value = 'Alt+Shift+9';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(searchClear?.hidden).toBe(false);
      expect(searchCount?.textContent).toContain('Showing 1 of');
      expect(dialog?.textContent).toContain('Photo Studio');
      expect(dialog?.querySelectorAll('section[data-group]').length).toBe(1);

      if (searchClear) {
        const clrCs = getComputedStyle(searchClear);
        expect(contrastRatio(clrCs.color, clrCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      // Empty state when no match & Clear button resets cleanly.
      searchInput.value = 'zzzz-no-shortcut';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(dialog?.querySelector('[data-empty-filter="true"]')).toBeTruthy();
      expect(searchCount?.textContent).toContain('Showing 0 of');
      searchClear?.click();
      expect(searchInput.value).toBe('');
      expect(searchClear?.hidden).toBe(true);
      expect(dialog?.querySelectorAll('section[data-group]').length).toBe(4);

      // Capture-phase Escape clears non-empty filter first while keeping dialog open, then closes when empty.
      searchInput.value = 'World Lab';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(dialog?.open).toBe(true);
      expect(searchInput.value).toBe('');
    }

    // Switching mode tab to Gamepad updates bindings live.
    const gamepadBtn = dialog?.querySelector<HTMLButtonElement>(
      'button.aw-cg-mode-btn[data-mode="gamepad"]',
    );
    gamepadBtn?.click();
    expect(gamepadBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(dialog?.textContent).toContain('L3 Click (Toggle)');
    expect(dialog?.textContent).toContain('R2 / L2');

    // Native Escape cancel event closes dialog cleanly when filter is empty.
    dialog?.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(dialog?.open).toBe(false);

    // Trigger click opens and backdrop click closes cleanly.
    trigger?.click();
    expect(dialog?.open).toBe(true);
    dialog?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(dialog?.open).toBe(false);

    // CSSOM verifies @media (forced-colors: active) matches :hover specificity and styles search input with Field/FieldText (#3061).
    const styleEl = document.getElementById(CONTROLS_GUIDE_STYLE_ID) as HTMLStyleElement | null;
    expect(styleEl?.sheet).not.toBeNull();
    const fcRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
      (r) =>
        typeof CSSMediaRule !== 'undefined' &&
        r instanceof CSSMediaRule &&
        r.conditionText.includes('forced-colors: active'),
    ) as CSSMediaRule | undefined;
    expect(fcRule).toBeDefined();
    const fcCss = Array.from(fcRule?.cssRules ?? [])
      .map((r) => r.cssText)
      .join('\n')
      .toLowerCase();
    expect(fcCss).toContain('button.aw-cg-trigger:hover');
    expect(fcCss).toContain('dialog.aw-cg-dialog button.aw-cg-search-clear:hover');
    expect(fcCss).toContain('dialog.aw-cg-dialog button.aw-cg-device-filter:hover');
    expect(fcCss).toContain('dialog.aw-cg-dialog button.aw-cg-copy-btn:hover');
    expect(fcCss).toContain(
      'dialog.aw-cg-dialog button.aw-cg-device-filter[aria-pressed="true"]:hover',
    );
    expect(fcCss).toContain('background: field');
    expect(fcCss).toContain('color: fieldtext');

    // Clean View hides trigger pill cleanly.
    document.documentElement.classList.add('aw-clean');
    if (trigger) {
      expect(getComputedStyle(trigger).display).toBe('none');
    }
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');

    // stop() removes trigger, dialog, and style completely.
    activeHandle.stop();
    activeHandle = null;
    expect(document.querySelector(`button.${CONTROLS_GUIDE_TRIGGER_CLASS}`)).toBeNull();
    expect(document.querySelector(`dialog.${CONTROLS_GUIDE_DIALOG_CLASS}`)).toBeNull();
    expect(document.getElementById(CONTROLS_GUIDE_STYLE_ID)).toBeNull();
  });

  it('clears top-center Compass and yields below top pills on 390x844 mobile, shrinks dialog for captions+toast, and hides both trigger & open dialog under body.aw-clean', async () => {
    await page.viewport(390, 844);
    try {
      const app = { exitPointerLock: vi.fn() } as unknown as App;
      activeHandle = attachControlsGuide(app, {
        initialMode: 'touch',
        storage: null,
      });

      const trigger = document.querySelector<HTMLButtonElement>(
        `button.${CONTROLS_GUIDE_TRIGGER_CLASS}`,
      );
      const dialog = document.querySelector<HTMLDialogElement>(
        `dialog.${CONTROLS_GUIDE_DIALOG_CLASS}`,
      );
      expect(trigger).toBeTruthy();
      expect(dialog).toBeTruthy();

      if (trigger) {
        const baseRect = trigger.getBoundingClientRect();
        // Clears top-center bare-slash Compass (top: 12px, height: 40px -> bottom: 52px) & meets 44px WCAG tap target.
        expect(baseRect.top).toBeGreaterThanOrEqual(63);
        expect(baseRect.height).toBeGreaterThanOrEqual(43.5);
        expect(baseRect.right).toBeLessThanOrEqual(390.5);

        // Adding an active top-center pill shifts the trigger pill down to >= 108px without overlap.
        const oneillPill = document.createElement('div');
        oneillPill.className = 'aw-oneill-pill';
        oneillPill.textContent = "O'Neill";
        document.body.appendChild(oneillPill);
        extras.push(oneillPill);

        const yieldedRect = trigger.getBoundingClientRect();
        expect(yieldedRect.top).toBeGreaterThanOrEqual(107);
      }

      // Open dialog on 390x844: fits within viewport width and yields max-height when captions + toast are active.
      activeHandle.open();
      expect(dialog?.open).toBe(true);
      if (dialog) {
        const dRect = dialog.getBoundingClientRect();
        expect(dRect.left).toBeGreaterThanOrEqual(0);
        expect(dRect.right).toBeLessThanOrEqual(390.5);

        const capWrap = document.createElement('div');
        capWrap.className = 'aw-p-audio-captions';
        const capPill = document.createElement('div');
        capPill.className = 'aw-cap-pill';
        capPill.textContent = 'Wind';
        capWrap.appendChild(capPill);
        document.body.appendChild(capWrap);
        extras.push(capWrap);

        const toast = document.createElement('div');
        toast.className = 'aw-toast aw-show';
        toast.textContent = 'Saved';
        document.body.appendChild(toast);
        extras.push(toast);

        const maxH1 = Number.parseFloat(getComputedStyle(dialog).maxHeight);
        // 1 caption pill + toast: 844 - 248 = 596px.
        expect(maxH1).toBeLessThanOrEqual(600);

        const capPill2 = document.createElement('div');
        capPill2.className = 'aw-cap-pill';
        capPill2.textContent = 'River';
        capWrap.appendChild(capPill2);

        const maxH2 = Number.parseFloat(getComputedStyle(dialog).maxHeight);
        // 2 caption pills + toast: 844 - 300 = 544px (proving mobile max-width: 600px clamp did NOT override yields).
        expect(maxH2).toBeLessThanOrEqual(550);
      }

      // body.aw-clean hides BOTH trigger pill and open modal dialog cleanly.
      document.body.classList.add('aw-clean');
      if (trigger) expect(getComputedStyle(trigger).display).toBe('none');
      if (dialog) expect(getComputedStyle(dialog).display).toBe('none');
      document.body.classList.remove('aw-clean');
    } finally {
      await page.viewport(1440, 900);
    }
  });
});

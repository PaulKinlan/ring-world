import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { formatShortcut } from '../../key-labels.ts';
import { mountUi } from '../../mount.ts';
import { fakeApi, fakeState } from '../../testing.ts';
import {
  OPTIONS_OPEN_EVENT,
  OPTIONS_PERF_HUD_EVENT,
  OPTIONS_STORAGE_KEY,
  OPTIONS_STYLE_ID,
  type OptionsPerfHudEventDetail,
} from './public.ts';

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    map,
  };
}

describe('options panel browser integration', () => {
  it('renders bare-/ Options pill with 0 px overlap at 1440x900, wires live quality/audio/controls/launchers, and cleans up on destroy', async () => {
    await page.viewport(1440, 900);
    const root = document.createElement('div');
    document.body.append(root);
    const storage = fakeStorage();
    const qualityCalls: string[] = [];
    const modeCalls: string[] = [];
    const reducedCalls: boolean[] = [];
    const navigated: string[] = [];
    const audioCalls: string[] = [];

    (window as unknown as Record<string, unknown>).__arcwardAudioDirector = {
      muted: false,
      setMuted(m: boolean) {
        audioCalls.push(`muted:${m}`);
      },
      director: {
        setMasterVolume(v: number) {
          audioCalls.push(`master:${v.toFixed(2)}`);
        },
        setCategoryGain(cat: string, v: number) {
          audioCalls.push(`cat:${cat}=${v.toFixed(2)}`);
        },
        setMono(m: boolean) {
          audioCalls.push(`mono:${m}`);
        },
      },
    };

    const ui = mountUi(
      root,
      fakeApi({
        dev: false,
        storage,
        setMode(m) {
          modeCalls.push(m);
        },
        getQualityInfo() {
          return { quality: 'high', width: 1440, height: 900, dpr: 1 };
        },
        setQuality(q) {
          qualityCalls.push(q);
        },
        setCraftReducedMotion(on) {
          reducedCalls.push(on);
        },
        navigate(path) {
          navigated.push(path);
        },
      }),
    );
    ui.flush();

    const trigger = root.querySelector<HTMLButtonElement>('button.aw-opt-trigger');
    const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-opt-dialog');
    const sharePanel = root.querySelector<HTMLElement>('.aw-p-share');
    expect(trigger).toBeTruthy();
    expect(dialog).toBeTruthy();
    expect(sharePanel).toBeTruthy();
    if (!trigger || !dialog || !sharePanel) return;
    expect(dialog.hidden).toBe(true);
    expect(dialog.getAttribute('closedby')).toBe('any');

    // Zero overlap against Share and Help panels at 1440x900.
    const helpTrigger = root.querySelector<HTMLButtonElement>('button.aw-help-trigger');
    const tr = trigger.getBoundingClientRect();
    const sr = sharePanel.getBoundingClientRect();
    expect(tr.width).toBeGreaterThanOrEqual(32);
    expect(tr.height).toBeGreaterThanOrEqual(32);
    expect(tr.top).toBeGreaterThanOrEqual(sr.bottom - 0.5);
    if (helpTrigger) {
      const hr = helpTrigger.getBoundingClientRect();
      expect(tr.top).toBeGreaterThanOrEqual(hr.bottom - 0.5);
    }

    // Open via click, toggle quality/reduced-motion/mute/mode, and persist.
    trigger.click();
    await vi.waitFor(() => {
      expect(dialog.open).toBe(true);
    });
    expect(dialog.hidden).toBe(false);

    dialog.querySelector<HTMLButtonElement>('[data-opt-quality="low"]')?.click();
    dialog.querySelector<HTMLButtonElement>('[data-opt-toggle="reducedMotion"]')?.click();
    dialog.querySelector<HTMLButtonElement>('[data-opt-toggle="audioMuted"]')?.click();
    dialog.querySelector<HTMLButtonElement>('[data-opt-mode="fly"]')?.click();

    expect(qualityCalls).toContain('low');
    expect(reducedCalls).toContain(true);
    expect(audioCalls).toContain('muted:true');
    expect(modeCalls).toContain('fly');
    expect(storage.map.has(OPTIONS_STORAGE_KEY)).toBe(true);

    // Quick launcher for Help dispatches arcward:open-help and opens the live Help dialog cleanly.
    let helpOpened = false;
    const onHelp = () => {
      helpOpened = true;
    };
    document.addEventListener('arcward:open-help', onHelp);
    dialog.querySelector<HTMLButtonElement>('[data-opt-launch="help"]')?.click();
    expect(helpOpened).toBe(true);
    expect(dialog.open).toBe(false);
    document.removeEventListener('arcward:open-help', onHelp);
    const helpDialog = root.querySelector<HTMLDialogElement>('dialog.aw-help-dialog');
    if (helpDialog?.open) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(helpDialog.open).toBe(false);
    }

    // Quick launcher matches live bare-launchers [data-aw-launcher="<flag>"] in-page (zero reload),
    // and falls back to api.navigate when no in-page launcher exists.
    const liveDigBtn = document.createElement('button');
    liveDigBtn.type = 'button';
    liveDigBtn.setAttribute('data-aw-launcher', 'digging');
    let liveDigClicks = 0;
    liveDigBtn.addEventListener('click', () => {
      liveDigClicks += 1;
    });
    document.body.append(liveDigBtn);

    document.dispatchEvent(new CustomEvent(OPTIONS_OPEN_EVENT, { detail: { open: true } }));
    await vi.waitFor(() => {
      expect(dialog.open).toBe(true);
    });
    dialog.querySelector<HTMLButtonElement>('[data-opt-launch="dig"]')?.click();
    expect(liveDigClicks).toBe(1);
    expect(navigated.length).toBe(0);
    liveDigBtn.remove();

    document.dispatchEvent(new CustomEvent(OPTIONS_OPEN_EVENT, { detail: { open: true } }));
    await vi.waitFor(() => {
      expect(dialog.open).toBe(true);
    });
    dialog.querySelector<HTMLButtonElement>('[data-opt-launch="craft"]')?.click();
    expect(navigated.some((p) => p.includes('flags=craft'))).toBe(true);

    // Escape closes when open.
    document.dispatchEvent(new CustomEvent(OPTIONS_OPEN_EVENT, { detail: { open: true } }));
    await vi.waitFor(() => {
      expect(dialog.open).toBe(true);
    });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(dialog.open).toBe(false);
    expect(dialog.hidden).toBe(true);

    // Clean destroy removes ref-counted stylesheet cleanly.
    ui.destroy();
    root.remove();
    delete (window as unknown as Record<string, unknown>).__arcwardAudioDirector;
    expect(document.getElementById(OPTIONS_STYLE_ID)).toBeNull();
  });

  it('keeps the header Close button unclipped and dialog strictly on-screen at 390x844 mobile', async () => {
    try {
      await page.viewport(390, 844);
      const root = document.createElement('div');
      document.body.append(root);
      const mem = new Map<string, string>();
      const api = fakeApi({
        storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
        telemetry: true,
        gpc: false,
      });
      const ui = mountUi(root, api);
      try {
        root.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
        const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-opt-dialog');
        await vi.waitFor(() => {
          expect(dialog?.open).toBe(true);
        });
        const closeBtn = dialog?.querySelector<HTMLButtonElement>('.aw-opt-head button.aw-opt-btn');
        expect(closeBtn).not.toBeNull();
        const dlgRect = (dialog as HTMLDialogElement).getBoundingClientRect();
        const closeRect = (closeBtn as HTMLButtonElement).getBoundingClientRect();
        expect(dlgRect.left).toBeGreaterThanOrEqual(0);
        expect(dlgRect.right).toBeLessThanOrEqual(390);
        expect((dialog as HTMLDialogElement).scrollWidth).toBeLessThanOrEqual(
          (dialog as HTMLDialogElement).clientWidth + 1,
        );
        expect(getComputedStyle(closeBtn as HTMLButtonElement).flexShrink).toBe('0');
        expect((closeBtn as HTMLButtonElement).scrollWidth).toBeLessThanOrEqual(
          (closeBtn as HTMLButtonElement).clientWidth + 1,
        );
        expect(closeRect.right).toBeLessThanOrEqual(dlgRect.right);
      } finally {
        ui.destroy();
        root.remove();
      }
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it('keeps dialog.aw-opt-dialog full calc(100dvh - 36px) height in 844x390 landscape even with active captions, toast, and banners', async () => {
    await page.viewport(844, 390);
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.appendChild(root);
    const extras: HTMLElement[] = [];
    const mem = new Map<string, string>();
    const ui = mountUi(
      root,
      fakeApi({
        storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
      }),
    );
    try {
      const toastEl = root.querySelector<HTMLElement>('.aw-toast');
      if (toastEl) {
        toastEl.textContent = 'Link copied';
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
        const el = document.createElement('div');
        el.className = cls;
        document.body.append(el);
        extras.push(el);
      }

      root.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
      const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-opt-dialog');
      await vi.waitFor(() => {
        expect(dialog?.open).toBe(true);
      });
      const rect = dialog?.getBoundingClientRect();
      expect(Math.round(rect?.height ?? 0)).toBeGreaterThanOrEqual(340);
    } finally {
      ui.destroy();
      root.remove();
      for (const el of extras) el.remove();
      await page.viewport(1280, 720);
    }
  });

  it('copies the JSON performance report from Options when getPerformanceReport is wired', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.appendChild(root);
    const copied: string[] = [];
    const mem = new Map<string, string>();
    const ui = mountUi(
      root,
      fakeApi({
        storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
        copyText: async (text) => {
          copied.push(text);
        },
        getPerformanceReport: () =>
          JSON.stringify({
            device: { tier: 'laptop', backingSize: { width: 2880, height: 1800, dpr: 2 } },
          }),
      }),
    );
    try {
      root.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
      const btn = await vi.waitFor(() => {
        const el = root.querySelector<HTMLButtonElement>('button[data-opt-perf-report="true"]');
        if (!el) throw new Error('waiting for perf-report button');
        return el;
      });
      expect(btn).not.toBeNull();
      btn?.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(copied).toHaveLength(1);
      expect(JSON.parse(copied[0] ?? '{}')).toMatchObject({
        device: { tier: 'laptop', backingSize: { width: 2880, height: 1800, dpr: 2 } },
      });
    } finally {
      ui.destroy();
      root.remove();
    }
  });

  it('toggles Show FPS / Perf HUD in core Options, persists to storage, invokes setPerfHud, and resets cleanly', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.append(root);
    const perfHudCalls: boolean[] = [];
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    const ui = mountUi(
      root,
      fakeApi({
        storage,
        setPerfHud: (enabled) => perfHudCalls.push(enabled),
      }),
    );
    try {
      expect(perfHudCalls).toEqual([]);
      root.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
      const btn = await vi.waitFor(() => {
        const el = root.querySelector<HTMLButtonElement>('button[data-opt-toggle="showPerfHud"]');
        if (!el) throw new Error('waiting for showPerfHud toggle');
        return el;
      });
      expect(btn).not.toBeNull();
      expect(btn?.getAttribute('aria-pressed')).toBe('false');
      expect(btn?.textContent).toBe('Off');

      btn?.click();
      expect(btn?.getAttribute('aria-pressed')).toBe('true');
      expect(btn?.textContent).toBe('On');
      expect(perfHudCalls).toEqual([true]);
      expect(JSON.parse(mem.get(OPTIONS_STORAGE_KEY) ?? '{}')).toMatchObject({
        showPerfHud: true,
      });

      btn?.click();
      expect(btn?.getAttribute('aria-pressed')).toBe('false');
      expect(btn?.textContent).toBe('Off');
      expect(perfHudCalls).toEqual([true, false]);

      // Turning back ON then hitting Reset Defaults restores Off and invokes setPerfHud(false).
      btn?.click();
      expect(perfHudCalls).toEqual([true, false, true]);
      const resetBtn = root.querySelector<HTMLButtonElement>('.aw-opt-footer button.aw-opt-btn');
      resetBtn?.click();
      expect(btn?.getAttribute('aria-pressed')).toBe('false');
      expect(btn?.textContent).toBe('Off');
      expect(perfHudCalls).toEqual([true, false, true, false]);
    } finally {
      ui.destroy();
      root.remove();
    }
  });

  it('puts the FPS counter first in Graphics with its hotkey and Performance-panel hint, and mirrors Off/On from other controls (#4741)', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.append(root);
    const perfHudCalls: boolean[] = [];
    const mem = new Map<string, string>();
    // The Options Drawer's keys live in the same object and must survive.
    mem.set(
      OPTIONS_STORAGE_KEY,
      JSON.stringify({ version: 1, flagOverrides: { craft: true }, audioMuted: false }),
    );
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    const ui = mountUi(
      root,
      fakeApi({ storage, setPerfHud: (enabled) => perfHudCalls.push(enabled) }),
    );
    let uiAlive = true;
    const fire = (detail: OptionsPerfHudEventDetail) =>
      document.dispatchEvent(new CustomEvent(OPTIONS_PERF_HUD_EVENT, { detail }));
    try {
      root.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
      const graphics = await vi.waitFor(() => {
        const el = root.querySelector('[data-opt-section="graphics"]');
        if (!el) throw new Error('waiting for graphics section');
        return el;
      });
      const firstRow = graphics?.querySelector('.aw-opt-row');
      expect(firstRow?.getAttribute('data-opt-row')).toBe('fps');
      expect(firstRow?.querySelector('.aw-opt-label')?.textContent).toBe(
        `FPS counter (${formatShortcut('Alt+Shift+O')})`,
      );
      const btn = firstRow?.querySelector<HTMLButtonElement>(
        'button[data-opt-toggle="showPerfHud"]',
      );
      expect(btn?.getAttribute('aria-keyshortcuts')).toBe('Alt+Shift+O');
      const hintId = btn?.getAttribute('aria-describedby') ?? '';
      const hint = hintId ? document.getElementById(hintId) : null;
      expect(hint?.textContent).toContain('`');
      expect(hint?.textContent).toContain('Performance panel');
      expect(root.textContent).not.toContain('Show FPS / Perf HUD');

      // Boot with an existing shared storage key applies the initial `false` once.
      expect(perfHudCalls).toEqual([false]);
      perfHudCalls.length = 0;

      // Session hotkey activation is not persisted and does not flip the chip.
      fire({ active: true, source: 'hotkey' });
      expect(btn?.getAttribute('aria-pressed')).toBe('false');
      expect(perfHudCalls).toEqual([]);

      // Drawer / URL flag turned it on: chip shows On and adopts it so a chip Off clears it.
      fire({ active: true, source: 'flag' });
      expect(btn?.getAttribute('aria-pressed')).toBe('true');
      expect(perfHudCalls).toEqual([true]);
      expect(JSON.parse(mem.get(OPTIONS_STORAGE_KEY) ?? '{}')).toMatchObject({
        showPerfHud: true,
        flagOverrides: { craft: true },
        version: 1,
      });

      // Hidden from another control: chip and saved choice follow, no extra runtime call.
      fire({ active: false, source: 'flag' });
      expect(btn?.getAttribute('aria-pressed')).toBe('false');
      expect(btn?.textContent).toBe('Off');
      expect(perfHudCalls).toEqual([true]);
      expect(JSON.parse(mem.get(OPTIONS_STORAGE_KEY) ?? '{}').showPerfHud).toBe(false);

      // After destroy the listener is gone.
      ui.destroy();
      uiAlive = false;
      fire({ active: true, source: 'flag' });
      expect(perfHudCalls).toEqual([true]);
    } finally {
      if (uiAlive) ui.destroy();
      root.remove();
    }
  });

  it('keeps 2-button Low/High when setQualityPreset is omitted and renders 4-tier Low|Medium|High|Ultra picker with 0 overflow when wired (#4603)', async () => {
    // 1. Default (setQualityPreset omitted): preserves exact 2-button Low / High layout.
    const defaultRoot = document.createElement('div');
    document.body.append(defaultRoot);
    const defaultMem = new Map<string, string>();
    const defaultUi = mountUi(
      defaultRoot,
      fakeApi({
        storage: {
          getItem: (k) => defaultMem.get(k) ?? null,
          setItem: (k, v) => void defaultMem.set(k, v),
        },
      }),
    );
    try {
      defaultRoot.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
      await vi.waitFor(() => {
        expect(defaultRoot.querySelectorAll('[data-opt-quality]')).toHaveLength(2);
      });
      // Same words as the lighter-graphics card and its note (#4829).
      const qualityRow = defaultRoot.querySelector<HTMLElement>('[data-opt-row="quality"]');
      expect(qualityRow?.querySelector('.aw-opt-label')?.textContent).toBe('Graphics quality');
      expect(defaultRoot.querySelector('[data-opt-quality="low"]')?.textContent).toBe(
        'Low (lighter)',
      );
      expect(qualityRow?.querySelector('.aw-opt-hint')?.textContent).toContain('lighter graphics');
      // Asked to open on the quality row: the row is marked and the current level has focus.
      defaultRoot.querySelector<HTMLDialogElement>('dialog.aw-opt-dialog')?.close();
      document.dispatchEvent(
        new CustomEvent(OPTIONS_OPEN_EVENT, { detail: { open: true, focus: 'quality' } }),
      );
      expect(defaultRoot.querySelector<HTMLDialogElement>('dialog.aw-opt-dialog')?.open).toBe(true);
      expect(qualityRow?.hasAttribute('data-opt-highlight')).toBe(true);
      expect(document.activeElement).toBe(
        defaultRoot.querySelector('[data-opt-quality][aria-checked="true"]'),
      );
      expect(defaultRoot.querySelectorAll('[data-quality-preset]')).toHaveLength(0);
    } finally {
      defaultUi.destroy();
      defaultRoot.remove();
    }

    // 2. When setQualityPreset is wired: 4-tier Low | Medium | High | Ultra + hint + 390x844 zero overflow.
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.append(root);
    const presetCalls: string[] = [];
    const mem = new Map<string, string>();
    const ui = mountUi(
      root,
      fakeApi({
        initial: fakeState({ qualityPreset: 'medium' }),
        storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
        setQualityPreset: (preset) => presetCalls.push(preset),
      }),
    );
    try {
      await page.viewport(390, 844);
      ui.flush();
      root.querySelector<HTMLButtonElement>('.aw-opt-trigger')?.click();
      const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-opt-dialog');
      await vi.waitFor(() => {
        expect(dialog?.open).toBe(true);
      });
      const btns = [...root.querySelectorAll<HTMLButtonElement>('button[data-quality-preset]')];
      expect(btns.map((b) => b.dataset.qualityPreset)).toEqual(['low', 'medium', 'high', 'ultra']);
      expect(btns.map((b) => b.textContent)).toEqual(['Low', 'Medium', 'High', 'Ultra']);
      const qualityGroup = btns[0]?.closest<HTMLElement>('[role="radiogroup"]');
      expect(qualityGroup?.getAttribute('aria-label')).toBe('Graphics quality');
      for (const b of btns) {
        expect(b.getAttribute('role')).toBe('radio');
        expect(b.hasAttribute('aria-pressed')).toBe(false);
      }
      const qualityHint = btns[0]?.closest('.aw-opt-row')?.querySelector('.aw-opt-hint');
      expect(qualityHint?.textContent).toContain('Medium');
      expect(qualityHint?.textContent).toContain('Ultra');
      expect(btns[1]?.getAttribute('aria-checked')).toBe('true');
      expect(btns.map((b) => b.tabIndex)).toEqual([-1, 0, -1, -1]);

      // Zero horizontal overflow at 390x844 mobile width.
      expect((dialog as HTMLDialogElement).scrollWidth).toBeLessThanOrEqual(
        (dialog as HTMLDialogElement).clientWidth + 1,
      );

      // ArrowRight from Medium moves focus + selects High cleanly (#4843).
      btns[1]?.focus();
      btns[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(document.activeElement).toBe(btns[2]);
      expect(btns[2]?.getAttribute('aria-checked')).toBe('true');
      expect(btns[1]?.getAttribute('aria-checked')).toBe('false');
      expect(presetCalls).toEqual(['high']);

      // Click Ultra -> persists qualityPreset: 'ultra', invokes setQualityPreset('ultra').
      btns[3]?.click();
      expect(btns[3]?.getAttribute('aria-checked')).toBe('true');
      expect(btns[2]?.getAttribute('aria-checked')).toBe('false');
      expect(btns.map((b) => b.tabIndex)).toEqual([-1, -1, -1, 0]);
      expect(presetCalls).toEqual(['high', 'ultra']);
      expect(JSON.parse(mem.get(OPTIONS_STORAGE_KEY) ?? '{}')).toMatchObject({
        quality: 'high',
        qualityPreset: 'ultra',
      });

      // Live external ui.update({ qualityPreset: 'low' }) syncs button aria-checked & roving tabindex.
      ui.update({ qualityPreset: 'low' });
      ui.flush();
      expect(btns[0]?.getAttribute('aria-checked')).toBe('true');
      expect(btns[3]?.getAttribute('aria-checked')).toBe('false');
      expect(btns.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);

      // Reset Defaults resets to High preset.
      root.querySelector<HTMLButtonElement>('.aw-opt-footer button.aw-opt-btn')?.click();
      expect(btns[2]?.getAttribute('aria-checked')).toBe('true');
      expect(presetCalls).toEqual(['high', 'ultra', 'high']);

      // Scale, Movement Mode, and Keyboard Layout chips expose radiogroup/radio + arrow navigation too.
      for (const attr of ['data-opt-scale', 'data-opt-mode', 'data-opt-preset'] as const) {
        const groupBtns = [...root.querySelectorAll<HTMLButtonElement>(`button[${attr}]`)];
        expect(groupBtns.length).toBeGreaterThanOrEqual(2);
        expect(groupBtns[0]?.closest('[role="radiogroup"]')).not.toBeNull();
        for (const b of groupBtns) {
          expect(b.getAttribute('role')).toBe('radio');
          expect(b.hasAttribute('aria-pressed')).toBe(false);
        }
        const activeBtn = groupBtns.find((b) => b.getAttribute('aria-checked') === 'true');
        expect(activeBtn).toBeDefined();
        activeBtn?.focus();
        activeBtn?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
        expect(document.activeElement).not.toBe(activeBtn);
        expect((document.activeElement as HTMLElement | null)?.getAttribute('aria-checked')).toBe(
          'true',
        );
      }
    } finally {
      ui.destroy();
      root.remove();
      await page.viewport(1280, 720);
    }
  });

  it('moves focus into dialog, traps Tab/Shift+Tab, fits 390x844 cleanly, and restores trigger focus on Escape (#5283)', async () => {
    await page.viewport(390, 844);
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.append(root);
    const ui = mountUi(root, fakeApi({ initial: fakeState() }));
    try {
      const trigger = root.querySelector<HTMLButtonElement>('.aw-opt-trigger');
      const dialog = root.querySelector<HTMLDialogElement>('dialog.aw-opt-dialog');
      expect(trigger).not.toBeNull();
      expect(dialog).not.toBeNull();

      trigger?.click();
      await vi.waitFor(() => {
        expect(dialog?.open).toBe(true);
      });
      const closeBtn = dialog?.querySelector<HTMLButtonElement>(
        'button.aw-opt-btn[aria-label="Close Options & Settings"]',
      );
      expect(closeBtn).not.toBeNull();
      expect(document.activeElement).toBe(closeBtn);
      expect(dialog && dialog.scrollWidth <= dialog.clientWidth).toBe(true);

      const focusables = [
        ...(dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ) ?? []),
      ].filter(
        (node) =>
          !node.hidden &&
          node.closest('[hidden]') === null &&
          node.tabIndex >= 0 &&
          getComputedStyle(node).display !== 'none',
      );
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      expect(first).toBe(closeBtn);
      expect(last && last !== first).toBe(true);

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

      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(dialog?.open).toBe(false);
      expect(document.activeElement).toBe(trigger);
    } finally {
      ui.destroy();
      root.remove();
      await page.viewport(1280, 720);
    }
  });
});

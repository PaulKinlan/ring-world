import { FRAME_BUDGET_MS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { formatModifierKey } from './key-labels.ts';
import {
  discoverPanels,
  LOCK_ESC_TIP,
  LOCK_ESC_TIP_KEY,
  LOCK_HINT_FIRST_COUNT,
  LOCK_HINT_FIRST_MS,
  LOCK_HINT_SEEN_KEY,
  mountUi,
  UI_UPDATE_MS,
} from './mount.ts';
import { SCENE_LUMINANCE_DATASET_KEY, SCENE_LUMINANCE_EVENT } from './scrim.ts';
import { mountFake } from './test-mount.ts';
import { fakeApi, fakeState } from './testing.ts';
import type { Panel, PanelArea, UiState } from './types.ts';

const VALID_PANEL_AREAS: ReadonlySet<PanelArea> = new Set([
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]);
const PANEL_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function dispatchKey(init: KeyboardEventInit, target: EventTarget = document.body): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(ev);
  return ev;
}

describe('mountUi', () => {
  it('discovers every panel folder dynamically with unique metadata and dormant mount invariants (#1117)', () => {
    const modules = import.meta.glob<{ default?: Panel }>('./panels/*/panel.ts', { eager: true });
    const folderIds: string[] = [];
    for (const [path, mod] of Object.entries(modules)) {
      const folder = path.replace(/^\.\/panels\//, '').replace(/\/panel\.ts$/, '');
      expect(mod.default, `missing default Panel export in ${path}`).toBeDefined();
      expect(mod.default?.id, `${path} panel id must match its folder name`).toBe(folder);
      folderIds.push(folder);
    }

    const panels = discoverPanels();
    expect(panels.length).toBeGreaterThan(0);
    expect(panels.length).toBe(folderIds.length);

    const seen = new Set<string>();
    for (let i = 0; i < panels.length; i++) {
      const panel = panels[i] as Panel;
      expect(panel.id, 'panel id must be kebab-case').toMatch(PANEL_ID_RE);
      expect(seen.has(panel.id), `duplicate panel id: ${panel.id}`).toBe(false);
      seen.add(panel.id);
      expect(VALID_PANEL_AREAS.has(panel.area), `${panel.id} invalid area`).toBe(true);
      expect(Number.isFinite(panel.order), `${panel.id} non-finite order`).toBe(true);
      expect(typeof panel.mount, `${panel.id} missing mount()`).toBe('function');

      if (i > 0) {
        const prev = panels[i - 1] as Panel;
        const ordered =
          prev.order < panel.order ||
          (prev.order === panel.order && prev.id.localeCompare(panel.id) < 0);
        expect(ordered, `panels out of canonical order: ${prev.id} before ${panel.id}`).toBe(true);
      }
    }
    expect([...seen].sort()).toEqual(folderIds.sort());

    // Verify release-mode mount placement, dormant default-flag contract, and clean teardown.
    const root = document.createElement('div');
    root.style.cssText = 'position:relative;width:1280px;height:720px';
    document.body.append(root);
    const ui = mountUi(root, fakeApi({ dev: false }));
    try {
      const initiallyDormant: string[] = [];
      for (const panel of panels) {
        const el = root.querySelector<HTMLElement>(`[data-panel="${panel.id}"]`);
        if (panel.devOnly) {
          expect(el, `${panel.id} is devOnly and must not mount in release builds`).toBeNull();
          continue;
        }
        expect(el, `${panel.id} must mount in release builds`).not.toBeNull();
        expect(
          el?.parentElement?.classList.contains(`aw-${panel.area}`),
          `${panel.id} must mount inside .aw-${panel.area}`,
        ).toBe(true);
        if (panel.toggled) {
          expect(el?.hidden, `toggled panel ${panel.id} must start hidden`).toBe(true);
        }
        if (el?.hidden) initiallyDormant.push(panel.id);
      }

      // Updating unrelated core state must keep toggled and dormant flag-gated panels hidden.
      ui.update({ dayFraction: 0.42, timeScale: 1 });
      ui.flush();
      for (const id of initiallyDormant) {
        const el = root.querySelector<HTMLElement>(`[data-panel="${id}"]`);
        expect(el?.hidden, `dormant panel ${id} must stay hidden with default flags`).toBe(true);
      }
    } finally {
      ui.destroy();
      expect(root.querySelector('.aw-ui')).toBeNull();
      root.remove();
    }

    // Verify dev-only panels mount in their declared areas when dev: true.
    const devMount = mountFake({ dev: true });
    for (const panel of panels) {
      if (!panel.devOnly) continue;
      const el = devMount.root.querySelector<HTMLElement>(`[data-panel="${panel.id}"]`);
      expect(el, `devOnly panel ${panel.id} must mount when dev: true`).not.toBeNull();
      expect(el?.parentElement?.classList.contains(`aw-${panel.area}`), panel.id).toBe(true);
    }
  });

  it('leaves dev-only panels out of release builds', () => {
    const { root } = mountFake({ dev: false });
    expect(root.querySelector('[data-panel="errors"]')).toBeNull();
    expect(root.querySelector('[data-panel="ring-picker"]')).not.toBeNull();
  });

  it('toggles the HUD with the backquote key', async () => {
    const { panel } = mountFake();
    const hud = panel('perf-hud');
    expect(hud.hidden).toBe(true);
    await userEvent.keyboard('`');
    expect(hud.hidden).toBe(false);
    await userEvent.keyboard('`');
    expect(hud.hidden).toBe(true);
  });

  it('opens the HUD at start in dev builds', () => {
    const { panel } = mountFake({ dev: true });
    expect(panel('perf-hud').hidden).toBe(false);
  });

  it('toggles clean view with H into a restore pill and ignores H in text inputs and selects', async () => {
    const { root, panel } = mountFake({
      dev: true,
      copyText: () => Promise.reject(new Error('denied')),
    });
    const areas = [...root.querySelectorAll<HTMLElement>('.aw-area')];
    const restore = root.querySelector<HTMLButtonElement>('.aw-restore');
    expect(restore?.hidden).toBe(true);
    for (const a of areas) expect(a.hidden).toBe(false);

    // Expanding ring-picker and focusing a <select> must ignore H so native select type-ahead still works.
    panel('ring-picker').querySelector<HTMLButtonElement>('button.aw-collapse')?.click();
    const select = panel('ring-picker').querySelector('select') as HTMLSelectElement;
    select.focus();
    await userEvent.keyboard('h');
    expect(restore?.hidden).toBe(true);

    // Focusing a text input (share fallback field) must also ignore H.
    panel('share').querySelector('button')?.click();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const linkInput = panel('share').querySelector('input') as HTMLInputElement;
    expect(document.activeElement).toBe(linkInput);
    await userEvent.keyboard('h');
    expect(restore?.hidden).toBe(true);
    linkInput.blur();

    // Pressing H outside typing targets enters clean view and shows the restore pill.
    await userEvent.keyboard('h');
    expect(restore?.hidden).toBe(false);
    for (const a of areas) expect(a.hidden).toBe(true);

    // Clicking the restore pill brings all panels back, keeping HUD state intact.
    restore?.click();
    expect(restore?.hidden).toBe(true);
    for (const a of areas) expect(a.hidden).toBe(false);
    expect(panel('perf-hud').hidden).toBe(false);

    // Pressing H on a non-text overlay control (button) still toggles clean view, and H restores.
    const modeBtn = panel('mode').querySelector('button') as HTMLButtonElement;
    modeBtn.focus();
    await userEvent.keyboard('h');
    expect(restore?.hidden).toBe(false);
    await userEvent.keyboard('h');
    expect(restore?.hidden).toBe(true);
  });

  it('updates the DOM at most 4 times a second, and only after a change', async () => {
    let renders = 0;
    const counter: Panel = {
      id: 'counter',
      area: 'top-left',
      order: 0,
      mount: () => ({ render: () => void renders++ }),
    };
    const root = document.createElement('div');
    document.body.append(root);
    const ui = mountUi(root, fakeApi(), { panels: [counter] });
    expect(renders).toBe(1); // first render
    const start = Date.now();
    while (Date.now() - start < 600) {
      ui.update({ dayFraction: Math.random() });
      await new Promise((r) => setTimeout(r, 5));
    }
    ui.update({ dayFraction: 0.5 });
    await new Promise((r) => setTimeout(r, UI_UPDATE_MS + 50));
    const after = renders;
    // 600 ms of changes plus the trailing one: at most 4 passes.
    expect(after - 1).toBeLessThanOrEqual(4);
    expect(after - 1).toBeGreaterThanOrEqual(1);
    await new Promise((r) => setTimeout(r, UI_UPDATE_MS + 50));
    expect(renders).toBe(after); // no change, no pass
    ui.destroy();
    root.remove();
  });

  it('every control is reachable by keyboard and has a name', async () => {
    const { root, ui } = mountFake({ dev: true });
    ui.flush();
    const controls = [...root.querySelectorAll<HTMLElement>('button, select, input')].filter(
      (c) => !c.closest('[hidden]'),
    );
    expect(controls.length).toBeGreaterThan(6);
    const tabStops: HTMLElement[] = [];
    for (const c of controls) {
      const labelledBy = c.getAttribute('aria-labelledby');
      const name =
        c.getAttribute('aria-label') ??
        (labelledBy ? root.querySelector(`#${CSS.escape(labelledBy)}`)?.textContent : null) ??
        (c.id ? root.querySelector(`label[for="${c.id}"]`)?.textContent : null) ??
        c.textContent;
      expect(name?.trim(), c.outerHTML).toBeTruthy();
      const inRadioGroup = c.getAttribute('role') === 'radio' && c.closest('[role="radiogroup"]');
      if (inRadioGroup) {
        expect(c.tabIndex).toBeGreaterThanOrEqual(-1);
        if (c.tabIndex >= 0) tabStops.push(c);
      } else {
        expect(c.tabIndex, c.outerHTML).toBeGreaterThanOrEqual(0);
        tabStops.push(c);
      }
    }
    (document.activeElement as HTMLElement | null)?.blur();
    const reached = new Set<Element>();
    for (let i = 0; i < tabStops.length + 2; i++) {
      await userEvent.tab();
      if (document.activeElement) reached.add(document.activeElement);
    }
    for (const c of tabStops) expect(reached.has(c), c.outerHTML).toBe(true);

    // Radios inside each visible radiogroup are reached via ArrowRight roving movement (#4843).
    for (const group of root.querySelectorAll<HTMLElement>('[role="radiogroup"]')) {
      if (group.closest('[hidden]')) continue;
      const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')].filter(
        (r) => !r.closest('[hidden]'),
      );
      if (radios.length === 0) continue;
      const entry = radios.find((r) => r.tabIndex === 0);
      expect(entry, group.outerHTML).toBeDefined();
      entry?.focus();
      const groupReached = new Set<Element>(document.activeElement ? [document.activeElement] : []);
      for (let i = 0; i < radios.length; i++) {
        await userEvent.keyboard('{ArrowRight}');
        if (document.activeElement) groupReached.add(document.activeElement);
      }
      for (const r of radios) expect(groupReached.has(r), r.outerHTML).toBe(true);
    }
  });

  it('costs well under the 1 ms UI budget per update pass', async () => {
    const { ui } = mountFake({ dev: true });
    const n = 100;
    // Change everything every pass: the worst case.
    const m = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          const change: Partial<UiState> = {
            dayFraction: i / n,
            timeScale: i % 2 === 0 ? 1 : 1000,
            mode: i % 2 === 0 ? 'walk' : 'fly',
          };
          ui.update(change);
          ui.flush();
          // Include the style and layout work the change causes, not only the script.
          void document.body.offsetHeight;
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const perPass = m.ms / n;
    // A pass runs at most 4 times a second, so per 60 fps frame the cost is perPass / 15.
    const perFrame = m.normalisedMs / n / 15;
    console.info(
      `ui: raw=${perPass.toFixed(3)} ms/pass, norm=${perFrame.toFixed(4)} ms/frame (runner ${m.runnerFactor.toFixed(2)}x)`,
    );
    // Budget: FRAME_BUDGET_MS.ui per frame (1 ms). Fails only at 10x (AGENTS.md rule 9).
    expect(perFrame).toBeLessThan(FRAME_BUDGET_MS.ui * 10);
  });

  it('keeps cold mount flush and active perf-hud graph/bar redraws under budget', async () => {
    const perfHud = discoverPanels().find((p) => p.id === 'perf-hud') as Panel;
    const cold = await measureBudget(
      () => {
        const root = document.createElement('div');
        document.body.append(root);
        const ui = mountUi(root, fakeApi({ dev: true }));
        ui.destroy();
        root.remove();
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    console.info(
      `ui cold mount (dev:true): raw=${cold.ms.toFixed(3)} ms, norm=${cold.normalisedMs.toFixed(3)} ms (runner ${cold.runnerFactor.toFixed(2)}x)`,
    );
    // Target < 10 ms even with all dev panels; CI allows 10x headroom (AGENTS.md rule 9).
    expect(cold.normalisedMs).toBeLessThan(100);

    // Measure perf-hud actively redrawing 8 bars + graph across 60 flushes (not skipped by changed keys).
    const hudRoot = document.createElement('div');
    document.body.append(hudRoot);
    const hudUi = mountUi(hudRoot, fakeApi({ dev: true }), { panels: [perfHud] });
    hudUi.toggleHud(true);
    await new Promise((r) => setTimeout(r, 60));
    const n = 60;
    const hud = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          hudUi.sink.write([
            {
              k: 'hist',
              n: 'gpu.sky',
              th: 'render',
              t: Date.now(),
              count: 60,
              p50: 0.8,
              p95: 1 + (i % 5) * 0.2,
              p99: 1.8,
              max: 2,
            },
            {
              k: 'hist',
              n: 'gpu.terrain',
              th: 'render',
              t: Date.now(),
              count: 60,
              p50: 1.5,
              p95: 2.2 + (i % 4) * 0.3,
              p99: 3.1,
              max: 3.4,
            },
            {
              k: 'hist',
              n: 'render.frame',
              th: 'render',
              t: Date.now(),
              count: 60,
              p50: 0.7,
              p95: 0.9,
              p99: 1.2,
              max: 1.5,
            },
            {
              k: 'hist',
              n: 'sim.tick',
              th: 'sim',
              t: Date.now(),
              count: 60,
              p50: 0.03,
              p95: 0.05,
              p99: 0.08,
              max: 0.2,
            },
          ]);
          hudUi.flush();
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const perPass = hud.ms / n;
    const perFrame = hud.normalisedMs / n / 15;
    console.info(
      `ui active perf-hud: raw=${perPass.toFixed(3)} ms/pass, norm=${perFrame.toFixed(4)} ms/frame (runner ${hud.runnerFactor.toFixed(2)}x)`,
    );
    // Budget: 0.2 ms per panel per frame; CI fails only at 10x (AGENTS.md rule 9).
    expect(perFrame).toBeLessThan(2);
    hudUi.destroy();
    hudRoot.remove();
  });

  it('each panel costs well under 0.2 ms per frame', async () => {
    for (const panel of discoverPanels()) {
      const root = document.createElement('div');
      document.body.append(root);
      const ui = mountUi(root, fakeApi({ dev: true }), { panels: [panel] });
      if (panel.toggled) ui.toggleHud(true);
      ui.sink.write([
        {
          k: 'hist',
          n: 'gpu.sky',
          th: 'render',
          t: Date.now(),
          count: 1,
          p50: 1,
          p95: 2,
          p99: 2,
          max: 2,
        },
        { k: 'error', th: 'sim', t: 1, msg: 'boom' },
      ]);
      await new Promise((r) => setTimeout(r, 20));
      const n = 50;
      const m = await measureBudget(
        () => {
          for (let i = 0; i < n; i++) {
            ui.update({ dayFraction: i / n, timeScale: i + 1 });
            ui.flush();
            void document.body.offsetHeight;
          }
        },
        { rounds: 3, warmups: 1, pauseMs: 10 },
      );
      const perFrame = m.normalisedMs / n / 15;
      console.info(
        `ui panel ${panel.id}: raw=${(m.ms / n / 15).toFixed(4)} ms, norm=${perFrame.toFixed(4)} ms/frame (runner ${m.runnerFactor.toFixed(2)}x)`,
      );
      // Budget 0.2 ms per panel per frame (task ui-overlay); fails only at 10x.
      expect(perFrame).toBeLessThan(2);
      ui.destroy();
      root.remove();
    }
  });

  it('marks single-choice buttons with a radio mark and on/off buttons with a switch mark (#4828)', () => {
    const { root, panel } = mountFake();
    const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
    const mark = (el: Element) => {
      const cs = getComputedStyle(el, '::before');
      return {
        shown: cs.content !== 'none',
        w: Number.parseFloat(cs.width),
        h: Number.parseFloat(cs.height),
        bg: cs.backgroundImage,
      };
    };
    // Walk / Fly are a single-choice radiogroup (#4828, #4843): round radio mark + aria-checked.
    const [walk, fly] = [...panel('mode').querySelectorAll<HTMLElement>('button[data-aw-kind]')];
    expect(walk?.dataset.awKind).toBe('choice');
    expect(fly?.dataset.awKind).toBe('choice');
    expect(walk?.getAttribute('role')).toBe('radio');
    expect(fly?.getAttribute('role')).toBe('radio');
    expect(walk?.hasAttribute('aria-pressed')).toBe(false);
    expect(fly?.hasAttribute('aria-pressed')).toBe(false);
    const walkMark = mark(walk as HTMLElement);
    expect(walkMark.shown).toBe(true);
    expect(Math.abs(walkMark.w - walkMark.h)).toBeLessThan(0.5);
    const selected = walk?.getAttribute('aria-checked') === 'true' ? walk : fly;
    const other = selected === walk ? fly : walk;
    expect(mark(selected as HTMLElement).bg).toContain('radial-gradient');
    expect(mark(other as HTMLElement).bg).toBe('none');

    // A toggle gets a wide switch mark; off and on differ in where the knob sits.
    const toggle = document.createElement('button');
    toggle.dataset.awKind = 'toggle';
    toggle.setAttribute('aria-pressed', 'false');
    toggle.textContent = 'Craft';
    host.append(toggle);
    const off = mark(toggle);
    expect(off.shown).toBe(true);
    expect(off.w).toBeGreaterThan(off.h * 1.5);
    toggle.setAttribute('aria-pressed', 'true');
    const on = mark(toggle);
    expect(on.bg).not.toBe(off.bg);

    // A plain action button gets no mark.
    const plain = document.createElement('button');
    plain.textContent = 'New world';
    host.append(plain);
    expect(mark(plain).shown).toBe(false);
  });

  it('keeps reduced-motion and forced-colors rules valid in Chromium (no mixed vendor selectors)', () => {
    const { root } = mountFake();
    const sheet = root.querySelector('style')?.sheet;
    expect(sheet).toBeTruthy();
    const mediaRules = [...(sheet?.cssRules ?? [])].filter(
      (r): r is CSSMediaRule => r instanceof CSSMediaRule,
    );
    const reduced = mediaRules.find((r) =>
      r.conditionText.includes('prefers-reduced-motion: reduce'),
    );
    expect(reduced).toBeTruthy();
    const reducedSelectors = [...(reduced?.cssRules ?? [])].map(
      (r) => (r as CSSStyleRule).selectorText,
    );
    expect(reducedSelectors.some((s) => s.includes('.aw-toast'))).toBe(true);
    expect(reducedSelectors.some((s) => s.includes('::-webkit-slider-thumb'))).toBe(true);

    const forced = mediaRules.find((r) => r.conditionText.includes('forced-colors'));
    expect(forced).toBeTruthy();
    const forcedSelectors = [...(forced?.cssRules ?? [])].map(
      (r) => (r as CSSStyleRule).selectorText,
    );
    expect(forcedSelectors.some((s) => s.includes('::-webkit-slider-runnable-track'))).toBe(true);
    expect(forcedSelectors.some((s) => s.includes('::-webkit-slider-thumb'))).toBe(true);
  });

  it('keeps keys and clicks on its controls away from game input on the window', async () => {
    const { panel, ui } = mountFake();
    const seen: string[] = [];
    const listen = (e: Event) => seen.push(`${e.type}:${(e as KeyboardEvent).code ?? ''}`);
    for (const t of ['keydown', 'mousedown', 'pointerdown', 'wheel'])
      window.addEventListener(t, listen);
    try {
      const [walk, fly] = [...panel('mode').querySelectorAll('button')];
      fly?.focus();
      await userEvent.keyboard(' ');
      ui.flush();
      expect(fly?.getAttribute('aria-checked')).toBe('true'); // Space selected the radio
      await userEvent.click(walk as HTMLElement);
      walk?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
      expect(seen).toEqual([]);
      // The HUD key still works with a control focused.
      await userEvent.keyboard('`');
      expect(panel('perf-hud').hidden).toBe(false);
      // Keys outside the overlay still reach the game.
      (document.activeElement as HTMLElement | null)?.blur();
      await userEvent.keyboard(' ');
      expect(seen).toContain('keydown:Space');
    } finally {
      for (const t of ['keydown', 'mousedown', 'pointerdown', 'wheel'])
        window.removeEventListener(t, listen);
    }
  });

  it('toggles .aw-locked and auto-fades the pointer-lock hint, suppressed by unlock, clean view, or showLockHint: false (#326)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let locked = false;
      // A store that says the hint has been seen often enough: the short duration applies.
      const seen = new Map<string, string>([[LOCK_HINT_SEEN_KEY, '9']]);
      const storage = {
        getItem: (k: string) => seen.get(k) ?? null,
        setItem: (k: string, v: string) => void seen.set(k, v),
      };
      const { root, ui } = mountFake({ isPointerLocked: () => locked, storage });
      const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
      const hint = root.querySelector<HTMLElement>('.aw-lock-hint') as HTMLElement;
      expect(host.classList.contains('aw-locked')).toBe(false);
      expect(hint.classList.contains('aw-show')).toBe(false);

      locked = true;
      document.dispatchEvent(new Event('pointerlockchange'));
      expect(host.classList.contains('aw-locked')).toBe(true);
      expect(hint.classList.contains('aw-show')).toBe(true);
      expect(hint.querySelector('kbd')?.textContent).toBe('Tab');
      expect(hint.querySelector('.aw-lock-hint-main')?.textContent).toBe('Tab Show cursor');
      expect(hint.textContent).toContain(`Hold ${formatModifierKey('Alt')} to peek`);
      expect(hint.textContent).not.toContain('Esc');

      await vi.advanceTimersByTimeAsync(3600);
      expect(hint.classList.contains('aw-show')).toBe(false);

      // Re-entering lock shows the hint again; clean view (H) hides it immediately.
      locked = false;
      document.dispatchEvent(new Event('pointerlockchange'));
      locked = true;
      document.dispatchEvent(new Event('pointerlockchange'));
      expect(hint.classList.contains('aw-show')).toBe(true);
      ui.toggleCleanView?.(true);
      expect(hint.hidden).toBe(true);
      expect(hint.classList.contains('aw-show')).toBe(false);

      const suppressed = mountFake({ isPointerLocked: () => true, showLockHint: false });
      const suppressedHint = suppressed.root.querySelector<HTMLElement>(
        '.aw-lock-hint',
      ) as HTMLElement;
      expect(suppressedHint.hidden).toBe(true);
      expect(suppressedHint.classList.contains('aw-show')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the pointer-lock hint brief on the first three locks, large and clear of the top banner (#4831, #6305)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(LOCK_HINT_FIRST_MS).toBe(3500);
      let locked = false;
      const store = new Map<string, string>();
      const storage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      };
      const { root } = mountFake({ isPointerLocked: () => locked, storage });
      const hint = root.querySelector<HTMLElement>('.aw-lock-hint') as HTMLElement;
      const relock = () => {
        locked = false;
        document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab', key: 'Tab' }));
        document.dispatchEvent(new Event('pointerlockchange'));
        locked = true;
        document.dispatchEvent(new Event('pointerlockchange'));
      };
      for (let i = 1; i <= LOCK_HINT_FIRST_COUNT; i++) {
        relock();
        expect(store.get(LOCK_HINT_SEEN_KEY)).toBe(String(i));
        await vi.advanceTimersByTimeAsync(LOCK_HINT_FIRST_MS - 100);
        expect(hint.classList.contains('aw-show')).toBe(true);
        await vi.advanceTimersByTimeAsync(200);
        expect(hint.classList.contains('aw-show')).toBe(false);
      }
      relock();
      await vi.advanceTimersByTimeAsync(3600);
      expect(hint.classList.contains('aw-show')).toBe(false);

      // Placed in the lower half of the view, away from the browser's banner at the top,
      // and its main line is larger than body text.
      relock();
      const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
      const hostRect = host.getBoundingClientRect();
      const r = hint.getBoundingClientRect();
      expect(r.top).toBeGreaterThan(hostRect.top + hostRect.height * 0.5);
      expect(r.bottom).toBeLessThan(hostRect.bottom);
      const main = hint.querySelector<HTMLElement>('.aw-lock-hint-main') as HTMLElement;
      expect(Number.parseFloat(getComputedStyle(main).fontSize)).toBeGreaterThan(
        Number.parseFloat(getComputedStyle(host).fontSize) * 1.2,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells the player about Tab once after they leave pointer lock with Esc (#4831)', () => {
    let locked = true;
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const { root } = mountFake({ isPointerLocked: () => locked, storage });
    const toast = root.querySelector<HTMLElement>('.aw-toast') as HTMLElement;
    if (!document.hasFocus()) return; // an unfocused test window cannot tell Esc from a blur
    document.dispatchEvent(new Event('pointerlockchange'));

    // Unlock right after a key of ours (Tab): no tip.
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab', key: 'Tab' }));
    locked = false;
    document.dispatchEvent(new Event('pointerlockchange'));
    expect(toast.textContent).not.toBe(LOCK_ESC_TIP);
    expect(store.has(LOCK_ESC_TIP_KEY)).toBe(false);

    // Unlock with no key behind it (the browser swallowed Esc): the tip, once.
    locked = true;
    document.dispatchEvent(new Event('pointerlockchange'));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 5000);
      locked = false;
      document.dispatchEvent(new Event('pointerlockchange'));
      expect(toast.textContent).toBe(LOCK_ESC_TIP);
      expect(toast.classList.contains('aw-show')).toBe(true);
      toast.textContent = '';
      locked = true;
      document.dispatchEvent(new Event('pointerlockchange'));
      locked = false;
      document.dispatchEvent(new Event('pointerlockchange'));
      expect(toast.textContent).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases pointer lock, expands collapsed panels, and focuses controls on M/R/T/K, blurring on Escape (#326)', () => {
    const exitSpy = vi.fn();
    const { panel, ui } = mountFake({ exitPointerLock: exitSpy });
    const ring = panel('ring-picker');
    const time = panel('time');
    const share = panel('share');

    // Ring picker starts collapsed at rest; confirm expand->collapse keeps it collapsed for KeyR.
    const collapseBtn = ring.querySelector<HTMLButtonElement>('button.aw-collapse');
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('false');
    collapseBtn?.click();
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('true');
    collapseBtn?.click();
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('false');

    // Also start from clean view to confirm panel hotkeys restore the overlay.
    ui.toggleCleanView?.(true);
    const pressKey = (code: string, target: EventTarget = document.body) => {
      const ev = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
      target.dispatchEvent(ev);
      return ev;
    };

    expect(pressKey('KeyR').defaultPrevented).toBe(true);
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(collapseBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(ring.contains(document.activeElement)).toBe(true);

    // Pressing Escape on a focused overlay control blurs back to the world.
    pressKey('Escape', document.activeElement as HTMLElement);
    expect(ring.contains(document.activeElement)).toBe(false);

    expect(pressKey('KeyT').defaultPrevented).toBe(true);
    expect(time.contains(document.activeElement)).toBe(true);

    expect(pressKey('KeyK', document.activeElement as HTMLElement).defaultPrevented).toBe(true);
    expect(share.contains(document.activeElement)).toBe(true);

    expect(pressKey('KeyM', document.activeElement as HTMLElement).defaultPrevented).toBe(true);
    expect(ring.contains(document.activeElement)).toBe(true);
    expect(exitSpy).toHaveBeenCalledTimes(4);
  });

  it('treats undefined pointerLockElement as unlocked and blurs overlay focus when lock is acquired (#326)', () => {
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'pointerLockElement');
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => undefined,
    });
    try {
      const noApi = mountFake();
      const noApiHost = noApi.root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
      expect(noApiHost.classList.contains('aw-locked')).toBe(false);
    } finally {
      if (desc) Object.defineProperty(document, 'pointerLockElement', desc);
      else
        delete (document as unknown as { pointerLockElement?: Element | null }).pointerLockElement;
    }

    let locked = false;
    const { panel } = mountFake({ isPointerLocked: () => locked, showLockHint: false });
    panel('time').querySelector<HTMLButtonElement>('button.aw-collapse')?.click();
    const pauseBtn = panel('time').querySelector<HTMLButtonElement>('button[data-action="pause"]');
    pauseBtn?.focus();
    expect(document.activeElement).toBe(pauseBtn);
    locked = true;
    document.dispatchEvent(new Event('pointerlockchange'));
    expect(document.activeElement).not.toBe(pauseBtn);
  });

  it('preserves live post-mount mutations on api (workbench pattern, #416)', () => {
    const api = fakeApi();
    const root = document.createElement('div');
    document.body.append(root);
    let panelRelease: (() => void) | undefined;
    const probePanel: Panel = {
      id: 'probe',
      area: 'top-left',
      order: 99,
      mount({ api: ctxApi }) {
        panelRelease = () => ctxApi.releaseGameInput?.();
        return {};
      },
    };
    const time = discoverPanels().find((p) => p.id === 'time');
    if (!time) throw new Error('expected time panel');
    const ui = mountUi(root, api, { panels: [time, probePanel] });
    try {
      const seenScales: number[] = [];
      let releaseCount = 0;
      api.setTimeScale = (x) => seenScales.push(x);
      api.releaseGameInput = () => {
        releaseCount += 1;
      };
      root.querySelector<HTMLButtonElement>('button[data-action="pause"]')?.click();
      panelRelease?.();
      expect(seenScales).toEqual([0]);
      expect(api.callsOf('setTimeScale')).toEqual([]);
      expect(releaseCount).toBe(1);
    } finally {
      ui.destroy();
      root.remove();
    }
  });

  it('binds 1-9 hotkeys dynamically via orderedTourPresets and preserves view (#179)', () => {
    const switched: { ringClass: string; preserveView: boolean }[] = [];
    const { panel } = mountFake({
      presets: [
        { id: 'bishop', name: 'Bishop' },
        { id: 'small', name: 'Small' },
        { id: 'custom-ring', name: 'Custom' },
        { id: 'great', name: 'Great' },
        { id: 'orbital', name: 'Orbital' },
        { id: 'tuned', name: 'Tuned' },
      ],
      initial: {
        ...fakeState(),
        ring: { ...fakeState().ring, ringClass: 'orbital' },
      },
      switchPreset(ringClass, opts) {
        switched.push({ ringClass, preserveView: opts.preserveView });
      },
    });

    // Ordered via orderedTourPresets: great, orbital, tuned, small, bishop, custom-ring.
    for (const code of ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6']) {
      expect(dispatchKey({ code }).defaultPrevented).toBe(true);
    }
    expect(switched).toEqual([
      { ringClass: 'great', preserveView: true },
      { ringClass: 'orbital', preserveView: true },
      { ringClass: 'tuned', preserveView: true },
      { ringClass: 'small', preserveView: true },
      { ringClass: 'bishop', preserveView: true },
      { ringClass: 'custom-ring', preserveView: true },
    ]);

    // Out-of-range digit keys are ignored.
    expect(dispatchKey({ code: 'Digit7' }).defaultPrevented).toBe(false);
    expect(dispatchKey({ code: 'Digit9' }).defaultPrevented).toBe(false);
    expect(switched).toHaveLength(6);

    // Non-editable overlay focus (button or Keep view checkbox) still handles 1-9 via onOverlayKey,
    // including key-only synthetic events where `code` is omitted.
    const keepView = panel('ring-picker').querySelector<HTMLInputElement>(
      'input[data-role="keep-view"]',
    );
    keepView?.focus();
    expect(dispatchKey({ key: '1' }, keepView as HTMLElement).defaultPrevented).toBe(true);
    expect(switched.at(-1)).toEqual({ ringClass: 'great', preserveView: true });
    const newWorld = [...panel('ring-picker').querySelectorAll('button')].find(
      (b) => b.textContent === 'New world',
    );
    newWorld?.focus();
    expect(dispatchKey({ code: 'Digit5' }, newWorld as HTMLElement).defaultPrevented).toBe(true);
    expect(switched.at(-1)).toEqual({ ringClass: 'bishop', preserveView: true });
  });

  it('ignores 1-9 hotkeys on modifiers, editable inputs, open dialogs, clean view, shader-debug, or missing switchPreset (#179)', () => {
    // When switchPreset is not wired, 1-9 keys do nothing and do not trigger navigate.
    const unpatched = mountFake({
      presets: [{ id: 'great', name: 'Great' }],
    });
    expect(dispatchKey({ code: 'Digit1' }).defaultPrevented).toBe(false);
    expect(unpatched.api.callsOf('navigate')).toEqual([]);

    const switched: string[] = [];
    const { panel, ui, root } = mountFake({
      presets: [
        { id: 'great', name: 'Great' },
        { id: 'orbital', name: 'Orbital' },
        { id: 'tuned', name: 'Tuned' },
        { id: 'small', name: 'Small' },
        { id: 'bishop', name: 'Bishop' },
      ],
      switchPreset(ringClass) {
        switched.push(ringClass);
      },
    });

    // Modifiers & repeat.
    for (const mod of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
      { repeat: true },
    ]) {
      expect(dispatchKey({ code: 'Digit1', ...mod }).defaultPrevented).toBe(false);
    }

    // Editable elements: INPUT (text), TEXTAREA, SELECT, contentEditable.
    const textInput = document.createElement('input');
    const textarea = document.createElement('textarea');
    const ce = document.createElement('div');
    ce.contentEditable = 'true';
    const select = panel('ring-picker').querySelector('select') as HTMLSelectElement;
    document.body.append(textInput, textarea, ce);
    try {
      for (const el of [textInput, textarea, ce, select]) {
        el.focus();
        expect(dispatchKey({ code: 'Digit2' }, el).defaultPrevented).toBe(false);
      }
      (document.activeElement as HTMLElement | null)?.blur();

      // Open modal <dialog open>.
      const dlg = document.createElement('dialog');
      dlg.setAttribute('open', '');
      document.body.append(dlg);
      try {
        expect(dispatchKey({ code: 'Digit3' }).defaultPrevented).toBe(false);
      } finally {
        dlg.remove();
      }

      // Clean view (.aw-ui.aw-clean).
      ui.toggleCleanView?.(true);
      expect(dispatchKey({ code: 'Digit4' }).defaultPrevented).toBe(false);
      ui.toggleCleanView?.(false);

      // Root host .aw-clean class applied directly.
      const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
      host.classList.add('aw-clean');
      expect(dispatchKey({ code: 'Digit4' }).defaultPrevented).toBe(false);
      host.classList.remove('aw-clean');

      // ?flags=shader-debug via state.address.flags (1-4 shader shortcuts + 5 ignored).
      ui.update({ address: { ...fakeState().address, flags: ['hud', 'shader-debug'] } });
      ui.flush();
      expect(dispatchKey({ code: 'Digit1' }).defaultPrevented).toBe(false);
      expect(dispatchKey({ code: 'Digit5' }).defaultPrevented).toBe(false);

      // Clearing shader-debug restores 1-5 hotkeys.
      ui.update({ address: { ...fakeState().address, flags: ['hud'] } });
      ui.flush();
      expect(dispatchKey({ code: 'Digit2' }).defaultPrevented).toBe(true);
      expect(switched).toEqual(['orbital']);

      // ?flags=shader-debug in URL search params is also respected dynamically.
      const prevUrl = window.location.href;
      try {
        window.history.replaceState(null, '', '?flags=hud,shader-debug');
        expect(dispatchKey({ code: 'Digit3' }).defaultPrevented).toBe(false);
      } finally {
        window.history.replaceState(null, '', prevUrl);
      }
    } finally {
      textInput.remove();
      textarea.remove();
      ce.remove();
    }
    expect(switched).toEqual(['orbital']);
  });

  it('updates --aw-bg-alpha on flush without re-rendering unrelated panels and stops cleanly (#166)', () => {
    const renders = vi.fn();
    const probePanel: Panel = {
      id: 'time',
      area: 'top-right',
      order: 1,
      mount: () => ({ render: renders }),
    };

    document.documentElement.dataset[SCENE_LUMINANCE_DATASET_KEY] = '0';
    const root = document.createElement('div');
    document.body.append(root);
    const ui = mountUi(root, fakeApi(), { panels: [probePanel] });
    try {
      const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
      expect(host.style.getPropertyValue('--aw-bg-alpha')).toBe('0.76');
      expect(renders).toHaveBeenCalledTimes(1);

      // Update sceneLuminance only -> updates CSS variable on flush without re-rendering panels.
      ui.update({ sceneLuminance: 1 });
      ui.flush();
      expect(host.style.getPropertyValue('--aw-bg-alpha')).toBe('0.88');
      expect(renders).toHaveBeenCalledTimes(1);

      // Host document luminance event also updates --aw-bg-alpha cleanly, then detaches on destroy.
      document.dispatchEvent(new CustomEvent(SCENE_LUMINANCE_EVENT, { detail: 0.5 }));
      ui.flush();
      expect(host.style.getPropertyValue('--aw-bg-alpha')).toBe('0.82');

      // Clean view hides panels but keeps .aw-restore visible over --aw-bg, so scrim alpha still adapts.
      ui.toggleCleanView?.(true);
      expect(host.classList.contains('aw-clean')).toBe(true);
      document.dispatchEvent(new CustomEvent(SCENE_LUMINANCE_EVENT, { detail: 1 }));
      ui.flush();
      expect(host.style.getPropertyValue('--aw-bg-alpha')).toBe('0.88');
      expect(renders).toHaveBeenCalledTimes(1);
    } finally {
      delete document.documentElement.dataset[SCENE_LUMINANCE_DATASET_KEY];
      ui.destroy();
      root.remove();
    }
  });

  it('does not steal focus on M/R/T/K panel hotkeys while a non-sheet modal dialog is open (#836)', () => {
    const { panel } = mountFake();
    const dialog = document.createElement('dialog');
    const dialogBtn = document.createElement('button');
    dialogBtn.type = 'button';
    dialogBtn.textContent = 'Close modal';
    dialog.append(dialogBtn);
    document.body.append(dialog);
    dialog.showModal();
    try {
      dialogBtn.focus();
      expect(document.activeElement).toBe(dialogBtn);
      for (const code of ['KeyM', 'KeyR', 'KeyT', 'KeyK']) {
        const ev = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
        dialogBtn.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(dialogBtn);
      }
      expect(panel('time').contains(document.activeElement)).toBe(false);
    } finally {
      dialog.close();
      dialog.remove();
    }
  });

  it('does not preventDefault Escape on modal dialogs mounted inside .aw-ui so native Escape-to-close works (#1024)', async () => {
    const { root, panel } = mountFake();
    const dialog = document.createElement('dialog');
    const dialogBtn = document.createElement('button');
    dialogBtn.type = 'button';
    dialogBtn.textContent = 'Dialog action';
    dialog.append(dialogBtn);
    panel('time').append(dialog);

    const windowEscapes: string[] = [];
    const onWinKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') windowEscapes.push(e.code);
    };
    window.addEventListener('keydown', onWinKey);

    try {
      dialog.showModal();
      dialogBtn.focus();
      expect(dialog.open).toBe(true);
      expect(document.activeElement).toBe(dialogBtn);

      // Synthetic Escape on the focused dialog button must not be defaultPrevented by onOverlayKey
      // and must not leak past .aw-ui to window listeners.
      const synth = dispatchKey({ code: 'Escape' }, dialogBtn);
      expect(synth.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(dialogBtn);
      expect(windowEscapes).toEqual([]);

      // Real browser Escape keypress closes the native modal <dialog>.
      await userEvent.keyboard('{Escape}');
      expect(dialog.open).toBe(false);

      // Outside a modal dialog, Escape on a regular overlay control still blurs back to the world.
      panel('time').querySelector<HTMLButtonElement>('button.aw-collapse')?.click();
      const pauseBtn = panel('time').querySelector<HTMLButtonElement>(
        'button[data-action="pause"]',
      );
      pauseBtn?.focus();
      expect(document.activeElement).toBe(pauseBtn);
      const blurEv = dispatchKey({ code: 'Escape' }, pauseBtn as HTMLElement);
      expect(blurEv.defaultPrevented).toBe(true);
      expect(root.contains(document.activeElement)).toBe(false);
    } finally {
      window.removeEventListener('keydown', onWinKey);
      if (dialog.open) dialog.close();
      dialog.remove();
    }
  });

  it('composes perf-hud max-height across simultaneous craft, atlas, privacy-card, and presence panels (#1024)', () => {
    const { root, panel } = mountFake({ dev: true });
    const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
    const perfHud = panel('perf-hud');
    const baseMaxH = Number.parseFloat(getComputedStyle(perfHud).maxHeight);

    const craft = panel('craft');
    const atlas = panel('atlas');
    const presence = panel('presence');
    const privacy = panel('telemetry-notice');

    craft.hidden = false;
    atlas.hidden = false;
    presence.hidden = false;
    const privacyCard = document.createElement('div');
    privacyCard.className = 'aw-privacy-card';
    privacy.append(privacyCard);

    try {
      const combinedMaxH = Number.parseFloat(getComputedStyle(perfHud).maxHeight);
      expect(combinedMaxH).toBeLessThan(baseMaxH);
      expect(getComputedStyle(host).getPropertyValue('--aw-rh-craft').trim()).toBe('120px');
      expect(getComputedStyle(host).getPropertyValue('--aw-rh-atlas').trim()).toBe('64px');
      expect(getComputedStyle(host).getPropertyValue('--aw-rh-privacy').trim()).toBe('246px');
      expect(getComputedStyle(host).getPropertyValue('--aw-rh-presence').trim()).toBe('56px');
    } finally {
      privacyCard.remove();
    }
  });

  it('focuses the Time panel on Shift+T so it stays reachable alongside quick-jump', () => {
    const { panel } = mountFake();
    const timePanel = panel('time');
    const ev = dispatchKey({ code: 'KeyT', shiftKey: true });
    expect(ev.defaultPrevented).toBe(true);
    expect(timePanel.contains(document.activeElement)).toBe(true);
  });
});

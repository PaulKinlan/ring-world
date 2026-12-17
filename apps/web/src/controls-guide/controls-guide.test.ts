import { defaultBindings, rebindAction } from '@arcward/input';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import controlsGuideFlag, { CONTROLS_GUIDE_FLAG } from '../flags/controls-guide.ts';
import {
  buildControlGroups,
  CONTROLS_A11Y_CHANGE_EVENT,
  CONTROLS_A11Y_STORAGE_KEY,
  CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT,
  CONTROLS_DEVICE_FILTERS,
  CONTROLS_OPTIONS_STORAGE_KEY,
  DEFAULT_CONTROLS_A11Y,
  detectInitialInputMode,
  filterControlGroups,
  formatControlsMarkdownCheatSheet,
  MAX_CONTROLS_A11Y_BYTES,
  mergeControlsA11yDetail,
  readControlsA11ySnapshot,
  readControlsCustomBindings,
  shouldToggleControlsGuideKey,
} from './bindings.ts';
import { attachControlsGuide, CONTROLS_GUIDE_CSS } from './boot.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('controls-guide pure bindings & A11y adaptation', () => {
  it('reads arcward.a11y.v1 cleanly and falls back safely on missing, corrupt, or throwing storage', () => {
    expect(readControlsA11ySnapshot(null)).toEqual(DEFAULT_CONTROLS_A11Y);
    expect(readControlsA11ySnapshot({ getItem: () => null })).toEqual(DEFAULT_CONTROLS_A11Y);
    expect(readControlsA11ySnapshot({ getItem: () => '{bad-json' })).toEqual(DEFAULT_CONTROLS_A11Y);
    expect(
      readControlsA11ySnapshot({
        getItem: () => {
          throw new Error('SecurityError');
        },
      }),
    ).toEqual(DEFAULT_CONTROLS_A11Y);

    const parsed = readControlsA11ySnapshot({
      getItem: (k) =>
        k === CONTROLS_A11Y_STORAGE_KEY
          ? JSON.stringify({ oneHandedPreset: 'left-hand', holdToToggleInput: true })
          : null,
    });
    expect(parsed).toEqual({ oneHandedPreset: 'left-hand', holdToToggleInput: true });

    const invalidEnum = readControlsA11ySnapshot({
      getItem: () => JSON.stringify({ oneHandedPreset: 'foot', holdToToggleInput: 'yes' }),
    });
    expect(invalidEnum).toEqual(DEFAULT_CONTROLS_A11Y);
  });

  it('merges partial a11y-settings-change details without losing existing fields', () => {
    const step1 = mergeControlsA11yDetail(DEFAULT_CONTROLS_A11Y, { oneHandedPreset: 'right-hand' });
    expect(step1).toEqual({ oneHandedPreset: 'right-hand', holdToToggleInput: false });
    const step2 = mergeControlsA11yDetail(step1, { holdToToggleInput: true });
    expect(step2).toEqual({ oneHandedPreset: 'right-hand', holdToToggleInput: true });
    expect(mergeControlsA11yDetail(step2, null)).toBe(step2);
    expect(mergeControlsA11yDetail(step2, [1, 2])).toBe(step2);
  });

  it('adapts 4 categorized control groups across Keyboard, Touch, Gamepad, A11y presets & all Alt+Shift+0..9 / Alt+Shift+N hotkeys', () => {
    const kbStd = buildControlGroups('keyboard', DEFAULT_CONTROLS_A11Y);
    expect(kbStd.map((g) => g.id)).toEqual([
      'movement-flight',
      'world-oneill',
      'navigation-tools',
      'photo-audio-ai',
    ]);
    expect(kbStd[0]?.rows.find((r) => r.action.includes('Sprint'))?.keys).toBe('Hold Shift');
    expect(kbStd[0]?.rows.find((r) => r.action.includes('Look'))?.keys).toContain('Drag Trackpad');
    expect(kbStd[0]?.rows.find((r) => r.action.includes('Auto-Walk'))?.keys).toBe('V');
    expect(kbStd[0]?.rows.find((r) => r.action === 'Walk ↔ Fly')?.keys).toBe('F');
    expect(kbStd[0]?.rows.find((r) => r.action.includes('Double-Tap Space'))?.owner).toBe(
      'interaction-v2',
    );

    // Verify all Wave 500+ Alt+Shift+0..9 and Alt+Shift+N hotkeys are documented cleanly.
    const allKeys = kbStd.flatMap((g) => g.rows.map((r) => r.keys)).join(' | ');
    for (const hotkey of [
      'Alt+Shift+0',
      'Alt+Shift+1',
      'Alt+Shift+2',
      'Alt+Shift+3',
      'Alt+Shift+4',
      'Alt+Shift+5',
      'Alt+Shift+6',
      'Alt+Shift+7',
      'Alt+Shift+8',
      'Alt+Shift+9',
      'Alt+Shift+N',
    ]) {
      expect(allKeys).toContain(hotkey);
    }

    const kbLeftToggle = buildControlGroups('keyboard', {
      oneHandedPreset: 'left-hand',
      holdToToggleInput: true,
    });
    expect(kbLeftToggle[0]?.rows.find((r) => r.action.includes('Look'))?.keys).toContain(
      'Drag Trackpad',
    );
    expect(kbLeftToggle[0]?.rows.find((r) => r.action.includes('Sprint'))?.keys).toBe(
      'Toggle Shift',
    );
    expect(kbLeftToggle[1]?.rows.find((r) => r.action.includes('Survey'))?.keys).toBe('Toggle E');

    const kbRight = buildControlGroups('keyboard', {
      oneHandedPreset: 'right-hand',
      holdToToggleInput: false,
    });
    expect(kbRight[0]?.rows.find((r) => r.action.includes('Walk / Strafe'))?.keys).toContain('W');
    expect(kbRight[0]?.rows.find((r) => r.action.includes('Look'))?.keys).toContain(
      'Drag Trackpad',
    );
    expect(kbRight[1]?.rows.find((r) => r.action.includes('Survey'))?.keys).toBe('Hold E');

    const touch = buildControlGroups('touch', DEFAULT_CONTROLS_A11Y);
    expect(touch[0]?.rows.some((r) => r.keys.includes('Left Thumb Stick'))).toBe(true);

    const gamepad = buildControlGroups('gamepad', DEFAULT_CONTROLS_A11Y);
    expect(gamepad[0]?.rows.some((r) => r.keys.includes('L3 Click'))).toBe(true);
    expect(gamepad[0]?.rows.some((r) => r.keys.includes('R2 / L2'))).toBe(true);

    // Pure live filter matches action, keys, notes & category titles case-insensitively.
    const byHotkey = filterControlGroups(kbStd, 'Alt+Shift+9');
    expect(byHotkey.matchedRows).toBe(1);
    expect(byHotkey.groups[0]?.id).toBe('photo-audio-ai');
    expect(byHotkey.groups[0]?.rows[0]?.action).toContain('Photo Studio');

    const byNote = filterControlGroups(kbStd, 'variometer');
    expect(byNote.matchedRows).toBeGreaterThanOrEqual(2);

    const noMatch = filterControlGroups(kbStd, 'nonexistent-xyz-999');
    expect(noMatch.matchedRows).toBe(0);
    expect(noMatch.groups).toEqual([]);
  });

  it('detects initial input mode across gamepad, coarse touch, and desktop keyboard', () => {
    expect(
      detectInitialInputMode({
        navigator: { getGamepads: () => [{ connected: true } as Gamepad], maxTouchPoints: 0 },
        matchMedia: () => ({ matches: false }) as MediaQueryList,
      } as unknown as Window),
    ).toBe('gamepad');

    expect(
      detectInitialInputMode({
        navigator: { getGamepads: () => [], maxTouchPoints: 5 },
        matchMedia: (q: string) => ({ matches: q.includes('coarse') }) as MediaQueryList,
      } as unknown as Window),
    ).toBe('touch');

    expect(
      detectInitialInputMode({
        navigator: { getGamepads: () => [], maxTouchPoints: 0 },
        matchMedia: () => ({ matches: false }) as MediaQueryList,
      } as unknown as Window),
    ).toBe('keyboard');
  });
});

describe('controls-guide ? (Shift+/) hotkey guard & #5106 CSS compliance', () => {
  const qKey = () => ({
    defaultPrevented: false,
    repeat: false,
    isComposing: false,
    keyCode: 191,
    altKey: false,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    key: '?',
    code: 'Slash',
    target: null,
  });

  it('accepts ? (Shift+/) and rejects bare /, modifiers, repeat, IME, editable controls, Clean View, and other modals', () => {
    const cleanDoc = {
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;

    expect(shouldToggleControlsGuideKey(qKey(), cleanDoc)).toBe(true);
    expect(shouldToggleControlsGuideKey({ ...qKey(), key: '/', shiftKey: false }, cleanDoc)).toBe(
      false,
    );
    expect(shouldToggleControlsGuideKey({ ...qKey(), ctrlKey: true }, cleanDoc)).toBe(false);
    expect(shouldToggleControlsGuideKey({ ...qKey(), altKey: true }, cleanDoc)).toBe(false);
    expect(shouldToggleControlsGuideKey({ ...qKey(), metaKey: true }, cleanDoc)).toBe(false);
    expect(shouldToggleControlsGuideKey({ ...qKey(), repeat: true }, cleanDoc)).toBe(false);
    expect(shouldToggleControlsGuideKey({ ...qKey(), isComposing: true }, cleanDoc)).toBe(false);
    expect(shouldToggleControlsGuideKey({ ...qKey(), keyCode: 229 }, cleanDoc)).toBe(false);
    expect(
      shouldToggleControlsGuideKey(
        { ...qKey(), target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget },
        cleanDoc,
      ),
    ).toBe(false);
    expect(
      shouldToggleControlsGuideKey(
        { ...qKey(), target: { tagName: 'TEXTAREA' } as unknown as EventTarget },
        cleanDoc,
      ),
    ).toBe(false);
    expect(
      shouldToggleControlsGuideKey(
        { ...qKey(), target: { tagName: 'SELECT' } as unknown as EventTarget },
        cleanDoc,
      ),
    ).toBe(false);

    const awCleanDoc = {
      ...cleanDoc,
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(shouldToggleControlsGuideKey(qKey(), awCleanDoc)).toBe(false);

    const otherModal = {} as Element;
    const ownDialog = {} as Element;
    const modalDoc = {
      ...cleanDoc,
      querySelectorAll: () => [otherModal],
    } as unknown as Document;
    expect(shouldToggleControlsGuideKey(qKey(), modalDoc, ownDialog)).toBe(false);

    const ownModalDoc = {
      ...cleanDoc,
      querySelectorAll: () => [ownDialog],
    } as unknown as Document;
    expect(shouldToggleControlsGuideKey(qKey(), ownModalDoc, ownDialog)).toBe(true);
  });

  it('keeps CSS strictly #5106 compliant and registers valid lazy FeatureFlag metadata', () => {
    expect(CONTROLS_GUIDE_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    expect(CONTROLS_GUIDE_CSS).toContain('top: max(14px, env(safe-area-inset-top, 0px));');
    expect(CONTROLS_GUIDE_CSS).toContain('left: calc(50% + 132px);');
    expect(CONTROLS_GUIDE_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(CONTROLS_GUIDE_CSS).toContain('prefers-reduced-motion: reduce');
    expect(CONTROLS_GUIDE_CSS).toContain('forced-colors: active');
    expect(CONTROLS_GUIDE_CSS).toContain('ButtonFace');
    expect(CONTROLS_GUIDE_CSS).toContain('ButtonText');
    expect(CONTROLS_GUIDE_CSS).toContain('GrayText');
    expect(CONTROLS_GUIDE_CSS).toContain('HighlightText');
    expect(CONTROLS_GUIDE_CSS).not.toContain('!important');

    expect(controlsGuideFlag.name).toBe(CONTROLS_GUIDE_FLAG);
    expect(controlsGuideFlag.task).toBe('controls-guide');
    expect(controlsGuideFlag.turnsOn.length).toBeGreaterThan(10);
    const stop = controlsGuideFlag.apply?.({} as unknown as App);
    expect(typeof stop).toBe('function');
    stop?.();
  });

  it('supports headless attach/toggle/a11y-change/stop cleanly without DOM errors', () => {
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const exitPointerLock = vi.fn();

    const doc = {
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
    } as unknown as Document;

    const win = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window & typeof globalThis;

    const app = { exitPointerLock } as unknown as App;
    const handle = attachControlsGuide(app, { doc, win, storage: null, initialMode: 'keyboard' });

    expect(handle.isOpen()).toBe(false);
    expect(handle.getInputMode()).toBe('keyboard');

    doc.dispatchEvent(
      new CustomEvent(CONTROLS_A11Y_CHANGE_EVENT, {
        detail: { oneHandedPreset: 'left-hand', holdToToggleInput: true },
      }),
    );
    expect(handle.getA11ySnapshot()).toEqual({
      oneHandedPreset: 'left-hand',
      holdToToggleInput: true,
    });

    const reboundJump = rebindAction(defaultBindings, 'jump', 'KeyF');
    expect(reboundJump.ok).toBe(true);
    if (reboundJump.ok) {
      doc.dispatchEvent(
        new CustomEvent(CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT, {
          detail: { bindings: reboundJump.bindings },
        }),
      );
      expect(handle.getCheatSheetMarkdown()).toContain('| Jump / Coyote-Jump | `F` |');
      doc.dispatchEvent(
        new CustomEvent(CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT, {
          detail: { bindings: defaultBindings },
        }),
      );
      expect(handle.getCheatSheetMarkdown()).toContain('| Jump / Coyote-Jump | `Space` |');
    }

    handle.open();
    expect(handle.isOpen()).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledOnce();

    // Live filter state & capture-phase Escape clears filter first, then closes dialog.
    handle.setFilterQuery('Alt+Shift+0');
    expect(handle.getFilterQuery()).toBe('Alt+Shift+0');
    const escEv1 = {
      code: 'Escape',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 27,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as Event;
    for (const fn of winListeners.get('keydown') ?? []) fn(escEv1);
    expect(handle.getFilterQuery()).toBe('');
    expect(handle.isOpen()).toBe(true);

    const escEv2 = {
      code: 'Escape',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 27,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as Event;
    for (const fn of winListeners.get('keydown') ?? []) fn(escEv2);
    expect(handle.isOpen()).toBe(false);

    handle.stop();
    expect(docListeners.get(CONTROLS_A11Y_CHANGE_EVENT)?.size ?? 0).toBe(0);
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('guards capture Escape against stacked modals, Clean View, external editables, syncs dialog close, guards Clean View focus, and ignores dialog padding clicks (#2877)', () => {
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const cleanClasses = new Set<string>();
    let otherModalOpen = false;
    let stackedAriaModalOpen = false;
    let fakeActiveEl: unknown = null;

    const triggerFocus = vi.fn();
    const externalFocus = vi.fn();

    interface FakeEl {
      tagName: string;
      type: string;
      className: string;
      textContent: string;
      value: string;
      hidden: boolean;
      open: boolean;
      isConnected: boolean;
      placeholder?: string;
      children: FakeEl[];
      attrs: Map<string, string>;
      listeners: Map<string, Set<(ev: unknown) => void>>;
      setAttribute(k: string, v: string): void;
      getAttribute(k: string): string | null;
      removeAttribute(k: string): void;
      hasAttribute(k: string): boolean;
      appendChild(c: FakeEl): FakeEl;
      replaceChildren(...c: FakeEl[]): void;
      addEventListener(type: string, fn: (ev: unknown) => void): void;
      dispatchEvent(ev: unknown): void;
      getBoundingClientRect(): {
        left: number;
        right: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
      };
      showModal(): void;
      close(): void;
      focus(): void;
      remove(): void;
    }

    const makeEl = (tag: string): FakeEl => {
      const el: FakeEl = {
        tagName: tag.toUpperCase(),
        type: '',
        className: '',
        textContent: '',
        value: '',
        hidden: false,
        open: false,
        isConnected: true,
        children: [],
        attrs: new Map(),
        listeners: new Map(),
        setAttribute(k, v) {
          this.attrs.set(k, v);
          if (k === 'open') this.open = true;
        },
        getAttribute(k) {
          return this.attrs.get(k) ?? null;
        },
        removeAttribute(k) {
          this.attrs.delete(k);
          if (k === 'open') this.open = false;
        },
        hasAttribute(k) {
          return this.attrs.has(k);
        },
        appendChild(c) {
          this.children.push(c);
          return c;
        },
        replaceChildren(...c) {
          this.children = c;
        },
        addEventListener(type, fn) {
          let s = this.listeners.get(type);
          if (!s) {
            s = new Set();
            this.listeners.set(type, s);
          }
          s.add(fn);
        },
        dispatchEvent(ev) {
          const e = ev as { type: string };
          for (const fn of this.listeners.get(e.type) ?? []) fn(ev);
        },
        getBoundingClientRect() {
          return { left: 100, right: 500, top: 80, bottom: 480, width: 400, height: 400 };
        },
        showModal() {
          this.open = true;
          this.attrs.set('open', '');
        },
        close() {
          this.open = false;
          this.attrs.delete('open');
        },
        focus() {
          if (this.className.includes('aw-cg-trigger')) triggerFocus();
        },
        remove() {
          this.isConnected = false;
        },
      };
      return el;
    };

    const body = makeEl('body');
    const head = makeEl('head');
    let builtDialog: FakeEl | null = null;
    const otherDlg = makeEl('dialog');
    const otherAriaModal = makeEl('div');

    const doc = {
      head,
      body,
      documentElement: {
        classList: { contains: (c: string) => cleanClasses.has(c) },
      },
      get activeElement() {
        return fakeActiveEl;
      },
      getElementById: () => null,
      createElement(tag: string) {
        const el = makeEl(tag);
        if (tag.toLowerCase() === 'dialog') builtDialog = el;
        return el;
      },
      querySelector(sel: string) {
        if (sel === 'dialog[open]')
          return otherModalOpen ? otherDlg : builtDialog?.open ? builtDialog : null;
        if (sel === '[aria-modal="true"]:not([hidden])')
          return stackedAriaModalOpen ? otherAriaModal : null;
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel.includes('dialog[open]')) {
          const out: FakeEl[] = [];
          if (builtDialog?.open) out.push(builtDialog);
          if (otherModalOpen) out.push(otherDlg);
          if (stackedAriaModalOpen) out.push(otherAriaModal);
          return out;
        }
        return [];
      },
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Document;

    const win = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window & typeof globalThis;

    const handle = attachControlsGuide({} as App, {
      doc,
      win,
      storage: null,
      initialMode: 'keyboard',
    });
    expect(builtDialog).not.toBeNull();
    const dlg = builtDialog as unknown as FakeEl;

    const fireWinEsc = (extra: Record<string, unknown> = {}) => {
      const ev = {
        key: 'Escape',
        code: 'Escape',
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 27,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: null,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        ...extra,
      } as unknown as Event;
      for (const fn of winListeners.get('keydown') ?? []) fn(ev);
      return ev as unknown as {
        preventDefault: ReturnType<typeof vi.fn>;
        stopPropagation: ReturnType<typeof vi.fn>;
      };
    };

    // 1. Stacked <dialog open> prevents Escape steal.
    handle.open();
    expect(handle.isOpen()).toBe(true);
    otherModalOpen = true;
    const escStacked = fireWinEsc();
    expect(handle.isOpen()).toBe(true);
    expect(escStacked.preventDefault).not.toHaveBeenCalled();
    otherModalOpen = false;

    // 2. Stacked [aria-modal="true"] prevents Escape steal.
    stackedAriaModalOpen = true;
    const escAria = fireWinEsc();
    expect(handle.isOpen()).toBe(true);
    expect(escAria.preventDefault).not.toHaveBeenCalled();
    stackedAriaModalOpen = false;

    // 3. Clean View prevents Escape steal and blocks focus restoration on close.
    cleanClasses.add('aw-clean');
    const escClean = fireWinEsc();
    expect(handle.isOpen()).toBe(true);
    expect(escClean.preventDefault).not.toHaveBeenCalled();
    fakeActiveEl = { isConnected: true, focus: externalFocus };
    handle.close();
    expect(handle.isOpen()).toBe(false);
    expect(externalFocus).not.toHaveBeenCalled();
    expect(triggerFocus).not.toHaveBeenCalled();
    cleanClasses.delete('aw-clean');

    // 4. External editable target prevents Escape steal.
    fakeActiveEl = null;
    handle.open();
    const extInput = { tagName: 'INPUT', type: 'text', isContentEditable: false };
    const escInput = fireWinEsc({ target: extInput });
    expect(handle.isOpen()).toBe(true);
    expect(escInput.preventDefault).not.toHaveBeenCalled();

    // 5. Clicking padding inside dialog bounds does NOT close; clicking outside rect DOES close.
    dlg.dispatchEvent({ type: 'click', target: dlg, clientX: 108, clientY: 88 });
    expect(handle.isOpen()).toBe(true);
    dlg.dispatchEvent({ type: 'click', target: dlg, clientX: 12, clientY: 12 });
    expect(handle.isOpen()).toBe(false);

    // 6. Native <dialog> 'close' event syncs openState, clears filter, and updates aria-expanded.
    handle.open();
    handle.setFilterQuery('Flight');
    expect(handle.isOpen()).toBe(true);
    dlg.open = false;
    dlg.dispatchEvent({ type: 'close' });
    expect(handle.isOpen()).toBe(false);
    expect(handle.getFilterQuery()).toBe('');

    handle.stop();
  });

  it('documents complete Wave 600 hotkeys, filters by input device, and exports Markdown cheat sheet (v3)', async () => {
    expect(CONTROLS_DEVICE_FILTERS.map((f) => f.id)).toEqual([
      'all',
      'keyboard',
      'mouse',
      'gamepad',
    ]);

    const groups = buildControlGroups('keyboard', DEFAULT_CONTROLS_A11Y);
    const allKeys = groups.flatMap((g) => g.rows.map((r) => r.keys)).join(' | ');
    const allActions = groups.flatMap((g) => g.rows.map((r) => r.action)).join(' | ');
    for (const hk of [
      'Alt+Shift+=',
      'Alt+Shift+0',
      'Alt+Shift+1',
      'Alt+Shift+2',
      'Alt+Shift+3',
      'Alt+Shift+4',
      'Alt+Shift+5',
      'Alt+Shift+6',
      'Alt+Shift+7',
      'Alt+Shift+8',
      'Alt+Shift+9',
      'Alt+Shift+L',
      'Alt+Shift+X',
      'Alt+Shift+G',
      'Alt+Shift+N',
    ]) {
      expect(allKeys).toContain(hk);
    }
    expect(allActions).toContain('Flight Autopilot');
    expect(allActions).toContain("O'Neill Zero-G Axis Flight");
    expect(allActions).toContain('Shared World Edits');

    // Device filter partitions rows cleanly and composes with search query.
    const kbOnly = filterControlGroups(groups, '', 'keyboard');
    const mouseOnly = filterControlGroups(groups, '', 'mouse');
    const padOnly = filterControlGroups(groups, '', 'gamepad');
    expect(kbOnly.matchedRows).toBeGreaterThan(15);
    expect(mouseOnly.matchedRows).toBeGreaterThan(5);
    expect(padOnly.matchedRows).toBeGreaterThan(5);
    expect(mouseOnly.groups.flatMap((g) => g.rows).every((r) => r.devices?.includes('mouse'))).toBe(
      true,
    );
    expect(padOnly.groups.flatMap((g) => g.rows).every((r) => r.devices?.includes('gamepad'))).toBe(
      true,
    );

    const padOneill = filterControlGroups(groups, 'Zero-G', 'gamepad');
    expect(padOneill.matchedRows).toBe(1);
    expect(padOneill.groups[0]?.rows[0]?.action).toContain("O'Neill Zero-G Axis Flight");

    // Markdown cheat sheet export includes mode, filter, headings & table rows.
    const md = formatControlsMarkdownCheatSheet(padOneill.groups, {
      mode: 'keyboard',
      a11y: DEFAULT_CONTROLS_A11Y,
      deviceFilter: 'gamepad',
      query: 'Zero-G',
    });
    expect(md).toContain('# Arcward Controls Cheat Sheet');
    expect(md).toContain('**Device Filter:** Gamepad');
    expect(md).toContain('| Action | Keys | Notes |');
    expect(md).toContain("O'Neill Zero-G Axis Flight");

    // Headless controller exposes deviceFilter + copyCheatSheet test seam.
    const copied: string[] = [];
    const handle = attachControlsGuide({} as unknown as App, {
      doc: undefined,
      win: undefined,
      storage: null,
      initialMode: 'keyboard',
      copyText: async (text) => {
        copied.push(text);
      },
    });
    expect(handle.getDeviceFilter()).toBe('all');
    handle.setDeviceFilter('mouse');
    expect(handle.getDeviceFilter()).toBe('mouse');
    expect(await handle.copyCheatSheet()).toBe(true);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain('**Device Filter:** Mouse & Trackpad');
    expect(copied[0]).toContain('Alt+Shift+0');
    handle.stop();
  });

  it('bounds arcward.a11y.v1 bytes before JSON.parse, enforces Object.hasOwn, and hardens mobile CSS & 4-selector Clean View', () => {
    expect(MAX_CONTROLS_A11Y_BYTES).toBe(16_384);

    // Oversized ASCII (> 16 KiB) and multibyte UTF-8 (> 16 KiB bytes, < 16K UTF-16 units) reject BEFORE JSON.parse.
    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      const hugeAscii = `{"oneHandedPreset":"left-hand","pad":"${'a'.repeat(MAX_CONTROLS_A11Y_BYTES)}"}`;
      expect(readControlsA11ySnapshot({ getItem: () => hugeAscii })).toEqual(DEFAULT_CONTROLS_A11Y);
      expect(parseSpy).not.toHaveBeenCalled();

      // 6,000 CJK chars = 6,000 UTF-16 code units (< 16,384) but 18,000 UTF-8 bytes (> 16,384).
      const hugeUtf8 = `{"oneHandedPreset":"left-hand","pad":"${'あ'.repeat(6_000)}"}`;
      expect(hugeUtf8.length).toBeLessThan(MAX_CONTROLS_A11Y_BYTES);
      expect(readControlsA11ySnapshot({ getItem: () => hugeUtf8 })).toEqual(DEFAULT_CONTROLS_A11Y);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }

    // Prototype-inherited keys are ignored in both mergeControlsA11yDetail and readControlsA11ySnapshot.
    const inherited = Object.create({
      oneHandedPreset: 'left-hand',
      holdToToggleInput: true,
    }) as Record<string, unknown>;
    expect(mergeControlsA11yDetail(DEFAULT_CONTROLS_A11Y, inherited)).toBe(DEFAULT_CONTROLS_A11Y);

    const proto = Object.prototype as Record<string, unknown>;
    const hadPreset = Object.hasOwn(proto, 'oneHandedPreset');
    const hadToggle = Object.hasOwn(proto, 'holdToToggleInput');
    try {
      proto.oneHandedPreset = 'right-hand';
      proto.holdToToggleInput = true;
      expect(readControlsA11ySnapshot({ getItem: () => '{}' })).toEqual(DEFAULT_CONTROLS_A11Y);
    } finally {
      if (!hadPreset) delete proto.oneHandedPreset;
      if (!hadToggle) delete proto.holdToToggleInput;
    }

    // CSS contract: zero !important, zero .aw-ui[hidden], 4-selector Clean View on BOTH trigger & dialog,
    // mobile trigger clearance & yield stack, and mobile dialog clamp BEFORE caption/toast max-height yields.
    expect(CONTROLS_GUIDE_CSS).not.toContain('!important');
    expect(CONTROLS_GUIDE_CSS).not.toContain('.aw-ui[hidden]');
    expect(CONTROLS_GUIDE_CSS).toContain('box-sizing: border-box;');
    expect(CONTROLS_GUIDE_CSS).toContain('overscroll-behavior: contain;');

    for (const sel of [
      'html.aw-clean button.aw-cg-trigger',
      'body.aw-clean button.aw-cg-trigger',
      '.aw-clean button.aw-cg-trigger',
      'body:has(.aw-ui.aw-clean) button.aw-cg-trigger',
      'html.aw-clean dialog.aw-cg-dialog',
      'body.aw-clean dialog.aw-cg-dialog',
      '.aw-clean dialog.aw-cg-dialog',
      'body:has(.aw-ui.aw-clean) dialog.aw-cg-dialog',
    ]) {
      expect(CONTROLS_GUIDE_CSS).toContain(sel);
    }

    const mobile720Idx = CONTROLS_GUIDE_CSS.indexOf('@media (max-width: 720px)');
    const mobile600Idx = CONTROLS_GUIDE_CSS.indexOf('@media (max-width: 600px)');
    const yieldCapIdx = CONTROLS_GUIDE_CSS.indexOf(
      ':where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-cg-dialog',
    );
    expect(mobile720Idx).toBeGreaterThan(-1);
    expect(mobile600Idx).toBeGreaterThan(mobile720Idx);
    expect(yieldCapIdx).toBeGreaterThan(mobile600Idx);
    expect(CONTROLS_GUIDE_CSS).toContain(
      'top: max(64px, calc(env(safe-area-inset-top, 0px) + 52px));',
    );
    expect(CONTROLS_GUIDE_CSS).toContain(
      'top: max(196px, calc(env(safe-area-inset-top, 0px) + 184px));',
    );
    expect(CONTROLS_GUIDE_CSS).toContain('max-height: calc(100dvh - 300px);');
    expect(CONTROLS_GUIDE_CSS).toContain('calc(100dvw - 2rem)');
    expect(CONTROLS_GUIDE_CSS).not.toContain('100vw');

    // Nullish opts and throwing obs.event do not crash attachControlsGuide.
    const obsSpy = vi.spyOn(obs, 'event').mockImplementation(() => {
      throw new Error('obs boom');
    });
    try {
      const h = attachControlsGuide(
        {} as unknown as App,
        null as unknown as Parameters<typeof attachControlsGuide>[1],
      );
      expect(() => h.open()).not.toThrow();
      expect(() => h.close()).not.toThrow();
      expect(() => h.stop()).not.toThrow();
    } finally {
      obsSpy.mockRestore();
    }
  });

  it('shows speed bindings by device and respects remapped speed keys', () => {
    const bindings = { ...defaultBindings, speedUp: ['KeyY'], speedDown: ['KeyU'] };
    const keyboard = buildControlGroups('keyboard', DEFAULT_CONTROLS_A11Y, bindings);
    expect(keyboard[0]?.rows.find((row) => row.action === 'Fly Speed — Faster')?.keys).toBe('Y');
    expect(keyboard[0]?.rows.find((row) => row.action === 'Fly Speed — Slower')?.keys).toBe('U');
    const pad = buildControlGroups('gamepad', DEFAULT_CONTROLS_A11Y);
    expect(pad[0]?.rows.find((row) => row.action === 'Fly speed')?.keys).toContain('D-pad');
  });

  it('reads customBindings from arcward.options.v1 safely and reflects keyboard & gamepad rebinds in Controls Guide rows', () => {
    expect(readControlsCustomBindings(null)).toBeNull();
    expect(readControlsCustomBindings({ getItem: () => '{bad' })).toBeNull();
    expect(
      readControlsCustomBindings({
        getItem: () => JSON.stringify({ pad: 'a'.repeat(MAX_CONTROLS_A11Y_BYTES) }),
      }),
    ).toBeNull();
    expect(
      readControlsCustomBindings({
        getItem: () =>
          '{"customBindings":{"version":1,"bindings":{"__proto__":["KeyZ"],"jump":["KeyF"]}}}',
      }),
    ).toBeNull();

    const step1 = rebindAction(defaultBindings, 'jump', 'KeyF');
    expect(step1.ok).toBe(true);
    if (!step1.ok) return;
    const step2 = rebindAction(step1.bindings, 'survey', 'Pad5');
    expect(step2.ok).toBe(true);
    if (!step2.ok) return;

    const parsed = readControlsCustomBindings({
      getItem: (k) =>
        k === CONTROLS_OPTIONS_STORAGE_KEY
          ? JSON.stringify({
              fovDeg: 90,
              customBindings: { version: 1, bindings: step2.bindings },
            })
          : null,
    });
    expect(parsed).not.toBeNull();
    if (!parsed) return;

    const kb = buildControlGroups('keyboard', DEFAULT_CONTROLS_A11Y, parsed);
    expect(kb[0]?.rows.find((r) => r.action.includes('Jump'))?.keys).toBe('F');
    expect(kb[0]?.rows.find((r) => r.action.includes('Walk ↔ Fly'))?.keys).toBe('Space');

    const pad = buildControlGroups('gamepad', DEFAULT_CONTROLS_A11Y, parsed);
    expect(pad[1]?.rows.find((r) => r.action.includes('Survey'))?.keys).toBe('Hold RB / R1');
  });

  it('surfaces MV2 Ring Glider controls cleanly across keyboard, gamepad, touch, and cheat sheet (#5283)', () => {
    const kb = buildControlGroups('keyboard', DEFAULT_CONTROLS_A11Y);
    expect(kb[0]?.rows.find((r) => r.action === 'Ring Glider (Soar)')?.keys).toBe(
      'Space (Aloft) · C Dive',
    );

    const pad = buildControlGroups('gamepad', DEFAULT_CONTROLS_A11Y);
    expect(pad[0]?.rows.find((r) => r.action === 'Ring Glider (Soar)')?.keys).toBe(
      'A / Cross (Aloft) · L2 Dive',
    );

    const touch = buildControlGroups('touch', DEFAULT_CONTROLS_A11Y);
    expect(touch[0]?.rows.find((r) => r.action === 'Ring Glider & Craft')?.note).toContain(
      'MV2 Ring Glider',
    );

    const markdown = formatControlsMarkdownCheatSheet(kb, {
      mode: 'keyboard',
      a11y: DEFAULT_CONTROLS_A11Y,
    });
    expect(markdown).toContain('Ring Glider (Soar)');
  });
});

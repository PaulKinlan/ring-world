import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import controlsGuideFlag, { CONTROLS_GUIDE_FLAG } from '../flags/controls-guide.ts';
import {
  buildControlGroups,
  CONTROLS_A11Y_CHANGE_EVENT,
  CONTROLS_A11Y_STORAGE_KEY,
  DEFAULT_CONTROLS_A11Y,
  detectInitialInputMode,
  filterControlGroups,
  mergeControlsA11yDetail,
  readControlsA11ySnapshot,
  shouldToggleControlsGuideKey,
} from './bindings.ts';
import { attachControlsGuide, CONTROLS_GUIDE_CSS } from './boot.ts';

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
    expect(kbStd[0]?.rows.find((r) => r.action.includes('Walk ↔ Fly'))?.keys).toContain(
      'Double-Tap Space',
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
      'Q / E Turn',
    );
    expect(kbLeftToggle[0]?.rows.find((r) => r.action.includes('Sprint'))?.keys).toBe(
      'Toggle Shift',
    );
    expect(kbLeftToggle[1]?.rows.find((r) => r.action.includes('Survey'))?.keys).toBe('Toggle G');

    const kbRight = buildControlGroups('keyboard', {
      oneHandedPreset: 'right-hand',
      holdToToggleInput: false,
    });
    expect(kbRight[0]?.rows.find((r) => r.action.includes('Walk / Strafe'))?.keys).toContain(
      'I J K L',
    );
    expect(kbRight[0]?.rows.find((r) => r.action.includes('Look'))?.keys).toContain('U / O Turn');
    expect(kbRight[1]?.rows.find((r) => r.action.includes('Survey'))?.keys).toBe('Hold P / Click');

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
});

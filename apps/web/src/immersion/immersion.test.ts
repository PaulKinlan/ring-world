// Deterministic unit & integration tests for Desktop/Gamepad Immersion (#4800):
// - Keyboard Lock (`navigator.keyboard.lock(['Escape'])`) in Fullscreen + Pointer Lock
// - Gamepad `dual-rumble` haptics across craft boost, touchdown, thermals & digging
// - Strict Reduced Motion & Options toggles + zero cold-boot bare `/` bundle bloat
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry } from '../craft/bridge.ts';
import gamepadHapticsFlag, { GAMEPAD_HAPTICS_FLAG } from '../flags/gamepad-haptics.ts';
import keyboardLockFlag, { KEYBOARD_LOCK_FLAG } from '../flags/keyboard-lock.ts';
import {
  loadOptionsPreferences,
  normalizeOptionsPreferences,
  OPTION_TOGGLE_CATALOG,
} from '../options-drawer/preferences.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import {
  attachGamepadHaptics,
  buildHapticEffectParams,
  HAPTIC_CUE_COOLDOWNS_MS,
  type HapticGamepadLike,
  hasDualRumbleGamepad,
  supportsDualRumbleActuator,
} from './gamepad-haptics.ts';
import { attachKeyboardLock, isKeyboardLockSupported } from './keyboard-lock.ts';
import {
  GAMEPAD_HAPTICS_STATE_EVENT,
  IMMERSION_OPTIONS_OPEN_EVENT,
  GAMEPAD_HAPTICS_FLAG as PREF_HAPTICS_FLAG,
  KEYBOARD_LOCK_FLAG as PREF_KBD_LOCK_FLAG,
  readHapticsPreferenceState,
} from './preferences.ts';

function makeEventTarget() {
  const listeners = new Map<string, Set<EventListener>>();
  const dispatched: Array<{ type: string; detail?: unknown }> = [];
  return {
    listeners,
    dispatched,
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event): boolean {
      const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
      dispatched.push({ type: ev.type, ...(detail !== undefined ? { detail } : {}) });
      for (const fn of [...(listeners.get(ev.type) ?? [])]) {
        fn(ev);
      }
      return !(ev as { defaultPrevented?: boolean }).defaultPrevented;
    },
  };
}

function makeFakeDoc(
  opts: {
    fullscreen?: Element | null;
    pointerLock?: Element | null;
    visibility?: DocumentVisibilityState;
    focused?: boolean;
    modalOpen?: boolean;
    cleanView?: boolean;
    reducedAttr?: boolean;
  } = {},
) {
  const base = makeEventTarget();
  let fullscreenEl: Element | null = opts.fullscreen ?? null;
  let pointerLockEl: Element | null = opts.pointerLock ?? null;
  let visibility: DocumentVisibilityState = opts.visibility ?? 'visible';
  let focused = opts.focused ?? true;
  let modalOpen = opts.modalOpen ?? false;
  let cleanView = opts.cleanView ?? false;
  const attrs = new Map<string, string>();
  if (opts.reducedAttr) attrs.set('data-aw-reduced-motion', 'true');
  const exitPointerLock = vi.fn(() => {
    pointerLockEl = null;
  });

  const doc = {
    ...base,
    get fullscreenElement() {
      return fullscreenEl;
    },
    setFullscreen(el: Element | null) {
      fullscreenEl = el;
    },
    get pointerLockElement() {
      return pointerLockEl;
    },
    setPointerLock(el: Element | null) {
      pointerLockEl = el;
    },
    get visibilityState() {
      return visibility;
    },
    setVisibility(v: DocumentVisibilityState) {
      visibility = v;
    },
    hasFocus: () => focused,
    setFocus(v: boolean) {
      focused = v;
    },
    setModalOpen(v: boolean) {
      modalOpen = v;
    },
    setCleanView(v: boolean) {
      cleanView = v;
    },
    exitPointerLock,
    documentElement: {
      classList: { contains: (token: string) => cleanView && token === 'aw-clean' },
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      removeAttribute: (name: string) => attrs.delete(name),
    },
    body: {
      classList: { contains: () => false },
    },
    querySelectorAll: (selector: string) => {
      if (modalOpen && selector.includes('dialog')) return [{} as Element];
      return [];
    },
    querySelector: (selector: string) => {
      if (cleanView && selector.includes('aw-clean')) return {} as Element;
      if (modalOpen && selector.includes('dialog')) return {} as Element;
      return null;
    },
    activeElement: null as Element | null,
  };
  return doc;
}

function makeFakeWin(opts: { reducedMotion?: boolean } = {}) {
  const base = makeEventTarget();
  let reduced = Boolean(opts.reducedMotion);
  const mqlListeners = new Set<(ev: MediaQueryListEvent) => void>();
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  const win = {
    ...base,
    localStorage: storage,
    matchMedia: (query: string) => {
      if (query.includes('prefers-reduced-motion')) {
        return {
          media: query,
          get matches() {
            return reduced;
          },
          addEventListener: (_: string, fn: (ev: MediaQueryListEvent) => void) => {
            mqlListeners.add(fn);
          },
          removeEventListener: (_: string, fn: (ev: MediaQueryListEvent) => void) => {
            mqlListeners.delete(fn);
          },
        } as unknown as MediaQueryList;
      }
      return null as unknown as MediaQueryList;
    },
    setOsReducedMotion(next: boolean) {
      reduced = next;
      const ev = { matches: next } as MediaQueryListEvent;
      for (const fn of [...mqlListeners]) fn(ev);
    },
  };
  return { win, storage };
}

function makeFakeApp(flags: readonly string[] = []): App {
  const ringListeners = new Set<(u: unknown) => void>();
  const exitPointerLock = vi.fn();
  return {
    address: { ring: 'test', overrides: {}, flags: [...flags] },
    flags: [...flags],
    exitPointerLock,
    onRingChange: (fn: (u: unknown) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
    emitRingChange(next: unknown) {
      for (const fn of [...ringListeners]) fn(next);
    },
  } as unknown as App & { emitRingChange(next: unknown): void };
}

afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
});

describe('Keyboard Lock (navigator.keyboard.lock(["Escape"])) (#4800)', () => {
  it('feature-detects navigator.keyboard.lock safely across missing/present APIs', () => {
    expect(isKeyboardLockSupported(null)).toBe(false);
    expect(isKeyboardLockSupported({})).toBe(false);
    expect(isKeyboardLockSupported({ keyboard: {} })).toBe(false);
    expect(isKeyboardLockSupported({ keyboard: { lock: async () => {} } })).toBe(true);
  });

  it('locks Escape only when BOTH Fullscreen and Pointer Lock are active, unlocks cleanly, and handles async stale locks', async () => {
    const fsEl = {} as Element;
    const canvasEl = {} as Element;
    const doc = makeFakeDoc();
    const { win } = makeFakeWin();
    const app = makeFakeApp();
    let resolveDeferredLock: (() => void) | undefined;
    let callCount = 0;
    const lock = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) return Promise.resolve();
      return new Promise<void>((resolve) => {
        resolveDeferredLock = resolve;
      });
    });
    const unlock = vi.fn();

    const ctrl = attachKeyboardLock(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      nav: { keyboard: { lock, unlock } },
    });

    expect(ctrl.isSupported()).toBe(true);
    expect(ctrl.isLocked()).toBe(false);
    expect(lock).not.toHaveBeenCalled();

    // Fullscreen alone does not lock Escape.
    doc.setFullscreen(fsEl);
    doc.dispatchEvent(new Event('fullscreenchange'));
    expect(lock).not.toHaveBeenCalled();

    // Fullscreen + Pointer Lock together locks ['Escape'].
    doc.setPointerLock(canvasEl);
    doc.dispatchEvent(new Event('pointerlockchange'));
    expect(lock).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledWith(['Escape']);
    await Promise.resolve();
    expect(ctrl.isLocked()).toBe(true);

    // Window blur unlocks cleanly; focus re-acquires when still Fullscreen + Pointer Lock.
    win.dispatchEvent(new Event('blur'));
    expect(ctrl.isLocked()).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(1);

    win.dispatchEvent(new Event('focus'));
    expect(lock).toHaveBeenCalledTimes(2);
    // Cancel before the deferred promise resolves -> stale resolve must immediately unlock.
    doc.setFullscreen(null);
    doc.dispatchEvent(new Event('fullscreenchange'));
    expect(unlock).toHaveBeenCalledTimes(2);
    resolveDeferredLock?.();
    await Promise.resolve();
    expect(ctrl.isLocked()).toBe(false);
    expect(unlock).toHaveBeenCalledTimes(3);

    ctrl.stop();
  });

  it('intercepts brief Esc tap in Fullscreen + Pointer Lock to open Options without exiting Fullscreen, and ignores repeats/modals/editables', async () => {
    const el = {} as Element;
    const doc = makeFakeDoc({ fullscreen: el, pointerLock: el });
    const { win } = makeFakeWin();
    const app = makeFakeApp();
    const lock = vi.fn(async () => {});
    const unlock = vi.fn();
    const onOpenOptions = vi.fn();

    const ctrl = attachKeyboardLock(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      nav: { keyboard: { lock, unlock } },
      onOpenOptions,
    });
    await Promise.resolve();
    expect(ctrl.isLocked()).toBe(true);

    const dispatchEsc = (extra: Partial<KeyboardEvent> = {}) => {
      let prevented = Boolean(extra.defaultPrevented);
      const ev = {
        type: 'keydown',
        key: 'Escape',
        code: 'Escape',
        repeat: false,
        isComposing: false,
        keyCode: 27,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: null,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
        ...extra,
      } as unknown as KeyboardEvent;
      win.dispatchEvent(ev as unknown as Event);
      return prevented;
    };

    // Hold-Esc repeat, IME 229, modifier Esc, pre-prevented Esc, Clean View, editable, and open modals are ignored.
    expect(dispatchEsc({ repeat: true })).toBe(false);
    expect(dispatchEsc({ keyCode: 229 })).toBe(false);
    expect(dispatchEsc({ shiftKey: true })).toBe(false);
    expect(dispatchEsc({ defaultPrevented: true })).toBe(true);
    expect(
      dispatchEsc({ target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget }),
    ).toBe(false);

    doc.setModalOpen(true);
    expect(dispatchEsc()).toBe(false);
    doc.setModalOpen(false);

    doc.setCleanView(true);
    expect(dispatchEsc()).toBe(false);
    doc.setCleanView(false);
    expect(onOpenOptions).not.toHaveBeenCalled();

    // Clean brief Escape tap while Fullscreen + Pointer Lock holds opens Options, exits Pointer Lock, keeps Fullscreen.
    expect(dispatchEsc()).toBe(true);
    expect(onOpenOptions).toHaveBeenCalledOnce();
    expect(doc.dispatched.some((e) => e.type === IMMERSION_OPTIONS_OPEN_EVENT)).toBe(true);
    expect(app.exitPointerLock).toHaveBeenCalledOnce();
    expect(unlock).toHaveBeenCalled();
    expect(doc.fullscreenElement).toBe(el);

    ctrl.stop();
  });

  it('ignores non-fullscreen Esc and catches lock/unlock rejections safely', async () => {
    const doc = makeFakeDoc({ fullscreen: null, pointerLock: {} as Element });
    const { win } = makeFakeWin();
    const app = makeFakeApp();
    const lock = vi.fn(async () => {
      throw new DOMException('Not allowed', 'InvalidStateError');
    });
    const unlock = vi.fn(() => {
      throw new Error('unlock error');
    });
    const onOpenOptions = vi.fn();

    const ctrl = attachKeyboardLock(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      nav: { keyboard: { lock, unlock } },
      onOpenOptions,
    });

    // Windowed Esc must pass through untouched.
    const ev = {
      type: 'keydown',
      key: 'Escape',
      code: 'Escape',
      repeat: false,
      defaultPrevented: false,
      preventDefault: vi.fn(),
    } as unknown as Event;
    win.dispatchEvent(ev);
    expect(onOpenOptions).not.toHaveBeenCalled();

    // Entering Fullscreen handles rejected lock & throwing unlock cleanly.
    doc.setFullscreen({} as Element);
    doc.dispatchEvent(new Event('fullscreenchange'));
    await Promise.resolve();
    expect(ctrl.isLocked()).toBe(false);

    expect(() => ctrl.stop()).not.toThrow();
  });
});

describe('Gamepad dual-rumble Haptics (#4800)', () => {
  it('feature-detects dual-rumble actuators and bounds subtle cue intensities', () => {
    expect(supportsDualRumbleActuator(null)).toBe(false);
    expect(supportsDualRumbleActuator({ effects: ['trigger-rumble'], playEffect: vi.fn() })).toBe(
      false,
    );
    expect(supportsDualRumbleActuator({ effects: ['dual-rumble'], playEffect: vi.fn() })).toBe(
      true,
    );
    expect(supportsDualRumbleActuator({ playEffect: vi.fn() })).toBe(true);

    expect(
      hasDualRumbleGamepad({
        getGamepads: () => [
          null,
          {
            connected: false,
            vibrationActuator: { effects: ['dual-rumble'], playEffect: vi.fn() },
          },
          { connected: true, vibrationActuator: { effects: ['dual-rumble'], playEffect: vi.fn() } },
        ],
      }),
    ).toBe(true);

    for (const cue of [
      'craft-boost',
      'landing-touchdown',
      'thermal-updraft',
      'terrain-dig',
    ] as const) {
      const p = buildHapticEffectParams(cue, Number.NaN);
      expect(p.strongMagnitude).toBeGreaterThan(0);
      expect(p.strongMagnitude).toBeLessThanOrEqual(0.55);
      expect(p.weakMagnitude).toBeGreaterThan(0);
      expect(p.weakMagnitude).toBeLessThanOrEqual(0.55);
      expect(p.duration).toBeLessThanOrEqual(250);
    }
    const soft = buildHapticEffectParams('landing-touchdown', 2);
    const hard = buildHapticEffectParams('landing-touchdown', 40);
    expect(hard.strongMagnitude).toBeGreaterThan(soft.strongMagnitude);
  });

  it('triggers cues across craft boost, landing touchdown, thermal updrafts & terrain digging with cooldowns', () => {
    const doc = makeFakeDoc();
    const { win } = makeFakeWin();
    const app = makeFakeApp(['craft']) as App & { emitRingChange(next: unknown): void };
    const playEffect = vi.fn(async (_type: string, _params: unknown) => 'complete');
    const reset = vi.fn(async () => {});
    const pads: Array<HapticGamepadLike | null> = [
      null,
      {
        connected: true,
        vibrationActuator: {
          effects: ['dual-rumble'],
          playEffect,
          reset,
        },
      },
    ];
    let nowMs = 1_000;

    const ctrl = attachGamepadHaptics(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      nav: { getGamepads: () => pads },
      now: () => nowMs,
    });
    expect(ctrl.isSupported()).toBe(true);
    expect(ctrl.isEnabled()).toBe(true);

    const publishCraft = (patch: Partial<Parameters<typeof publishCraftTelemetry>[1]>) => {
      publishCraftTelemetry(app, {
        tier: 'flycycle',
        mounted: true,
        speedMps: 20,
        velS: 20,
        velU: 0,
        velH: 0,
        altAglM: 10,
        energy: 1,
        boostActive: false,
        overWater: false,
        grounded: true,
        airDensity: 1,
        effectiveG: 1,
        rollRad: 0,
        reducedMotion: false,
        ...patch,
      });
    };

    // 1. Craft boost: first snapshot calibrates without firing; false->true fires once; cooldown guards rapid re-entry.
    publishCraft({ grounded: false, boostActive: false });
    expect(playEffect).toHaveBeenCalledTimes(0);

    publishCraft({ grounded: false, boostActive: true });
    expect(playEffect).toHaveBeenCalledTimes(1);
    expect(playEffect.mock.calls[0]?.[0]).toBe('dual-rumble');
    expect(playEffect.mock.calls[0]?.[1]).toEqual(buildHapticEffectParams('craft-boost'));

    publishCraft({ grounded: false, boostActive: false });
    nowMs += 100;
    publishCraft({ grounded: false, boostActive: true });
    expect(playEffect).toHaveBeenCalledTimes(1); // blocked by 450ms cooldown

    // 2. Landing touchdown (grounded false -> true while mounted)
    nowMs += HAPTIC_CUE_COOLDOWNS_MS['craft-boost'] + 10;
    publishCraft({ grounded: true, velH: -18 });
    expect(playEffect).toHaveBeenCalledTimes(2);
    expect(playEffect.mock.calls[1]?.[1]).toEqual(
      buildHapticEffectParams('landing-touchdown', -18),
    );

    // 3. Thermal updrafts (arcward:ring-thermals liftMps >= 0.35 with hysteresis)
    nowMs += 600;
    doc.dispatchEvent(
      new CustomEvent('arcward:ring-thermals', { detail: { active: true, liftMps: 0.1 } }),
    );
    expect(playEffect).toHaveBeenCalledTimes(2);

    doc.dispatchEvent(
      new CustomEvent('arcward:ring-thermals', { detail: { active: true, liftMps: 2.2 } }),
    );
    expect(playEffect).toHaveBeenCalledTimes(3);

    nowMs += 300;
    doc.dispatchEvent(
      new CustomEvent('arcward:ring-thermals', { detail: { active: true, liftMps: 2.4 } }),
    );
    expect(playEffect).toHaveBeenCalledTimes(3); // sustained thermal cooldown 1800ms

    // 4. Terrain digging (arcward:digging-state: ignores restore baseline and undo decrease; fires on increase)
    doc.dispatchEvent(new CustomEvent('arcward:digging-state', { detail: { editCount: 4 } }));
    expect(playEffect).toHaveBeenCalledTimes(3); // baseline save restore ignored

    doc.dispatchEvent(new CustomEvent('arcward:digging-state', { detail: { editCount: 3 } }));
    expect(playEffect).toHaveBeenCalledTimes(3); // undo ignored

    nowMs += 200;
    doc.dispatchEvent(new CustomEvent('arcward:digging-state', { detail: { editCount: 4 } }));
    expect(playEffect).toHaveBeenCalledTimes(4);
    expect(playEffect.mock.calls[3]?.[1]).toEqual(buildHapticEffectParams('terrain-dig'));

    // Ring switch resets tracking safely without bogus touchdown.
    app.emitRingChange({});
    publishCraft({ grounded: true });
    expect(playEffect).toHaveBeenCalledTimes(4);

    clearCraftTelemetry(app);
    ctrl.stop();
    expect(reset).toHaveBeenCalled();
  });

  it('strictly honors Reduced Motion (OS, arcward.a11y.v1, data attribute) and Options toggles', () => {
    const doc = makeFakeDoc();
    const { win, storage } = makeFakeWin({ reducedMotion: true });
    const app = makeFakeApp();
    const playEffect = vi.fn(async (_type: string, _params: unknown) => 'complete');
    const reset = vi.fn(async () => {});
    const pads: HapticGamepadLike[] = [
      { connected: true, vibrationActuator: { effects: ['dual-rumble'], playEffect, reset } },
    ];
    let nowMs = 5_000;

    // Starts disabled because OS prefers-reduced-motion: reduce is active.
    expect(
      readHapticsPreferenceState({
        doc: doc as unknown as Document,
        win: win as unknown as Window,
        storage,
      }).reducedMotion,
    ).toBe(true);
    const ctrl = attachGamepadHaptics(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage,
      nav: { getGamepads: () => pads },
      now: () => nowMs,
    });
    expect(ctrl.isEnabled()).toBe(false);
    expect(ctrl.triggerCue('craft-boost')).toBe(false);
    expect(playEffect).not.toHaveBeenCalled();

    // Turn OS reduced motion off -> haptics enables cleanly.
    win.setOsReducedMotion(false);
    expect(ctrl.isEnabled()).toBe(true);
    expect(ctrl.triggerCue('craft-boost')).toBe(true);
    expect(playEffect).toHaveBeenCalledTimes(1);

    // Live A11y event enables reducedMotion -> resets actuators & blocks future cues.
    doc.dispatchEvent(
      new CustomEvent('arcward:a11y-settings-change', { detail: { reducedMotion: true } }),
    );
    expect(ctrl.isEnabled()).toBe(false);
    expect(reset).toHaveBeenCalledTimes(1);
    nowMs += 1_000;
    expect(ctrl.triggerCue('terrain-dig')).toBe(false);

    // Turn reducedMotion off, then disable via live Options toggle & GAMEPAD_HAPTICS_STATE_EVENT.
    doc.dispatchEvent(
      new CustomEvent('arcward:a11y-settings-change', { detail: { reducedMotion: false } }),
    );
    expect(ctrl.isEnabled()).toBe(true);

    doc.dispatchEvent(new CustomEvent(GAMEPAD_HAPTICS_STATE_EVENT, { detail: { enabled: false } }));
    expect(ctrl.isEnabled()).toBe(false);
    expect(reset).toHaveBeenCalledTimes(2);
    expect(ctrl.triggerCue('terrain-dig')).toBe(false);

    // Storage `arcward.options.v1` `flagOverrides['gamepad-haptics'] === false` & `gamepadHaptics: false` suppress cleanly.
    storage.setItem(
      'arcward.options.v1',
      JSON.stringify({
        version: 1,
        flagOverrides: { 'gamepad-haptics': false },
        audioMuted: false,
      }),
    );
    expect(
      readHapticsPreferenceState({
        doc: doc as unknown as Document,
        win: win as unknown as Window,
        storage,
      }).optionDisabled,
    ).toBe(true);

    // Turning tab hidden suppresses and resets active rumble; rejected playEffect never surfaces uncaught.
    storage.setItem(
      'arcward.options.v1',
      JSON.stringify({ version: 1, flagOverrides: {}, audioMuted: false }),
    );
    doc.dispatchEvent(new CustomEvent(GAMEPAD_HAPTICS_STATE_EVENT, { detail: { enabled: true } }));
    doc.setVisibility('hidden');
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(reset).toHaveBeenCalledTimes(3);
    expect(ctrl.triggerCue('craft-boost')).toBe(false);

    doc.setVisibility('visible');
    const rejectingPlay = vi.fn(async () => {
      throw new DOMException('NotAllowedError');
    });
    pads[0] = {
      connected: true,
      vibrationActuator: { effects: ['dual-rumble'], playEffect: rejectingPlay, reset },
    };
    nowMs += 1_000;
    expect(ctrl.triggerCue('craft-boost')).toBe(true);

    ctrl.stop();
  });
});

describe('Chrome Capabilities #4800 Lazy Flags & Options Catalog Parity', () => {
  it('registers keyboard-lock & gamepad-haptics as defaultEnabled live HUD & Comfort options with matching constants', () => {
    expect(KEYBOARD_LOCK_FLAG).toBe(PREF_KBD_LOCK_FLAG);
    expect(GAMEPAD_HAPTICS_FLAG).toBe(PREF_HAPTICS_FLAG);

    const all = allFlags();
    const byName = new Map(all.map((f) => [f.name, f]));
    expect(byName.get(KEYBOARD_LOCK_FLAG)?.defaultEnabled).toBe(true);
    expect(byName.get(KEYBOARD_LOCK_FLAG)?.configure).toBeUndefined();
    expect(byName.get(GAMEPAD_HAPTICS_FLAG)?.defaultEnabled).toBe(true);
    expect(byName.get(GAMEPAD_HAPTICS_FLAG)?.configure).toBeUndefined();

    // Bare `/` defaults activate both while supporting no-<flag> and -<flag> opt-outs.
    const defaults = new Set(flagsOn([], all).map((f) => f.name));
    expect(defaults.has(KEYBOARD_LOCK_FLAG)).toBe(true);
    expect(defaults.has(GAMEPAD_HAPTICS_FLAG)).toBe(true);

    const optOut = new Set(
      flagsOn(['no-keyboard-lock', '-gamepad-haptics'], all).map((f) => f.name),
    );
    expect(optOut.has(KEYBOARD_LOCK_FLAG)).toBe(false);
    expect(optOut.has(GAMEPAD_HAPTICS_FLAG)).toBe(false);

    // Options Drawer catalog & storage overrides stay synced.
    const catalogMap = new Map(OPTION_TOGGLE_CATALOG.map((item) => [item.flag, item]));
    expect(catalogMap.get(KEYBOARD_LOCK_FLAG)).toMatchObject({
      category: 'hud-comfort',
      defaultOn: true,
      applyMode: 'live',
    });
    expect(catalogMap.get(GAMEPAD_HAPTICS_FLAG)).toMatchObject({
      category: 'hud-comfort',
      defaultOn: true,
      applyMode: 'live',
    });
    expect(
      normalizeOptionsPreferences({
        flagOverrides: { 'gamepad-haptics': false, 'keyboard-lock': false },
      }).flagOverrides,
    ).toEqual({ 'gamepad-haptics': false, 'keyboard-lock': false });
    expect(loadOptionsPreferences(null).audioMuted).toBe(false);
  });

  it('defers runtime chunks on idle bare `/` boot and wakes cleanly on Fullscreen/PointerLock, gamepadconnected, or explicit flag', async () => {
    const doc = makeFakeDoc();
    const { win } = makeFakeWin();
    const lock = vi.fn(async () => {});
    const unlock = vi.fn();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);
    vi.stubGlobal('navigator', {
      keyboard: { lock, unlock },
      getGamepads: () => [],
    });

    const bareApp = makeFakeApp([]);
    const stopKbd = keyboardLockFlag.apply?.(bareApp);
    const stopPad = gamepadHapticsFlag.apply?.(bareApp);
    await vi.dynamicImportSettled();

    // Idle bare `/` without Fullscreen/PointerLock or a connected pad only listens passively.
    expect(win.listeners.get('gamepadconnected')?.size ?? 0).toBe(1);
    expect(doc.listeners.get('fullscreenchange')?.size ?? 0).toBe(1);
    expect(lock).not.toHaveBeenCalled();

    // Entering Fullscreen + Pointer Lock wakes keyboard-lock lazily and acquires Escape lock.
    const target = {} as Element;
    doc.setFullscreen(target);
    doc.setPointerLock(target);
    doc.dispatchEvent(new Event('fullscreenchange'));
    await vi.dynamicImportSettled();
    expect(lock).toHaveBeenCalledOnce();
    expect(lock).toHaveBeenCalledWith(['Escape']);

    // Connecting a gamepad wakes gamepad-haptics lazily and swaps out wake listener.
    win.dispatchEvent(new Event('gamepadconnected'));
    await vi.dynamicImportSettled();
    expect(win.listeners.get('gamepadconnected')?.size ?? 0).toBe(0);

    // Explicit `?flags=keyboard-lock,gamepad-haptics` loads eagerly & cleans up synchronously on teardown.
    const explicitApp = makeFakeApp([KEYBOARD_LOCK_FLAG, GAMEPAD_HAPTICS_FLAG]);
    const stopKbdExplicit = keyboardLockFlag.apply?.(explicitApp);
    const stopPadExplicit = gamepadHapticsFlag.apply?.(explicitApp);
    await vi.dynamicImportSettled();

    stopKbd?.();
    stopPad?.();
    stopKbdExplicit?.();
    stopPadExplicit?.();
    expect(unlock).toHaveBeenCalled();
  });
});

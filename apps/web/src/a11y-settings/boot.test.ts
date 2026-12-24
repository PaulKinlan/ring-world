// Unit, persistence, OS-fallback, cross-tab sync, event-replay, and lifecycle tests for
// `?flags=a11y-settings` (`apps/web/src/a11y-settings/boot.ts`, #1364, #1890).
import { parseFlags } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  A11Y_SETTINGS_FLAG,
  A11Y_SETTINGS_READY_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  type A11yPreferences,
  DEFAULT_A11Y_PREFERENCES,
} from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachA11ySettings, MAX_A11Y_PREFERENCES_BYTES } from './boot.ts';

function createFakeDomEnv(opts?: { reducedMotion?: boolean; throwMatchMedia?: boolean }) {
  const props = new Map<string, string>();
  const attrs = new Map<string, string>();
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const dispatched: Array<{ type: string; detail: unknown }> = [];

  const doc = {
    documentElement: {
      style: {
        setProperty: (k: string, v: string) => props.set(k, v),
        removeProperty: (k: string) => props.delete(k),
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      const detail = (ev as CustomEvent<unknown>).detail;
      dispatched.push({ type: ev.type, detail });
      for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  } as unknown as Document;

  const win = {
    matchMedia(query: string) {
      if (opts?.throwMatchMedia) throw new Error('matchMedia blocked');
      return {
        matches: query.includes('prefers-reduced-motion') && Boolean(opts?.reducedMotion),
        media: query,
      } as MediaQueryList;
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchStorage(ev: Partial<StorageEvent>) {
      for (const fn of winListeners.get('storage') ?? []) {
        fn(ev as unknown as Event);
      }
    },
  };

  return { doc, win, props, attrs, docListeners, winListeners, dispatched };
}

function makeStubApp(initialRing = 'amber-reach') {
  const ringListeners = new Set<(u: AppRingUpdate) => void>();
  const app = {
    spec: { name: initialRing },
    onRingChange(fn: (u: AppRingUpdate) => void) {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
  } as unknown as App;

  return {
    app,
    ringListeners,
    emitRing(specName: string | null) {
      for (const fn of ringListeners) {
        fn({
          spec: specName === null ? undefined : { name: specName },
        } as unknown as AppRingUpdate);
      }
    },
  };
}

describe('a11y-settings/boot (#1364, #1890)', () => {
  it('is on by default at every starting quality, so saved settings always apply, and honors opt-outs (#5006, #7566)', () => {
    expect(SKELETON_DEFAULT_FLAGS).toContain(A11Y_SETTINGS_FLAG);
    const bare = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(bare).toContain(A11Y_SETTINGS_FLAG);
    expect(flagsOn(bare, allFlags()).some((f) => f.name === A11Y_SETTINGS_FLAG)).toBe(true);
    expect(resolveSkeletonDefaultFlags(parseFlags(''), { lowStart: true })).toContain(
      A11Y_SETTINGS_FLAG,
    );
    expect(resolveSkeletonDefaultFlags(parseFlags('?flags=no-a11y-settings'))).not.toContain(
      A11Y_SETTINGS_FLAG,
    );
  });

  it('honors OS reducedMotion across missing, corrupt, non-object, and partial storage in one read', () => {
    const cases = [
      null,
      '{not-valid-json',
      'null',
      '[1, 2, 3]',
      '42',
      JSON.stringify({ uiScale: 1.5 }),
    ];

    for (const rawValue of cases) {
      const env = createFakeDomEnv({ reducedMotion: true });
      const { app } = makeStubApp();
      let getCalls = 0;
      const ctrl = attachA11ySettings(app, {
        doc: env.doc,
        win: env.win as unknown as Window,
        storage: {
          getItem: () => {
            getCalls++;
            return rawValue;
          },
        },
      });
      expect(getCalls).toBe(1);
      expect(ctrl.getPreferences().reducedMotion).toBe(true);
      expect(env.attrs.get('data-aw-reduced-motion')).toBe('true');
      ctrl.stop();
    }

    // Explicit false in storage wins over OS reducedMotion: true, and numeric fields clamp cleanly.
    const env = createFakeDomEnv({ reducedMotion: true });
    const { app } = makeStubApp();
    const ctrl = attachA11ySettings(app, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: {
        getItem: () =>
          JSON.stringify({
            uiScale: 9.9,
            captionScale: 0.1,
            ambienceGain: Number.NaN,
            effectsGain: -2,
            uiGain: 5,
            reducedMotion: false,
            softenFlashes: false,
          }),
      },
    });
    expect(ctrl.getPreferences()).toEqual({
      ...DEFAULT_A11Y_PREFERENCES,
      uiScale: 2,
      captionScale: 0.85,
      ambienceGain: 1,
      effectsGain: 0,
      uiGain: 1,
      reducedMotion: false,
      softenFlashes: false,
    });
    expect(env.attrs.has('data-aw-reduced-motion')).toBe(false);
    expect(env.attrs.has('data-aw-soften-flashes')).toBe(false);
    ctrl.stop();
  });

  it('survives throwing storage getters, throwing localStorage, and throwing matchMedia', () => {
    const env = createFakeDomEnv({ throwMatchMedia: true });
    const { app } = makeStubApp();
    const throwingWin = {
      ...env.win,
      get localStorage(): Storage {
        throw new Error('SecurityError');
      },
    } as unknown as Window;

    const ctrl = attachA11ySettings(app, {
      doc: env.doc,
      win: throwingWin,
    });
    expect(ctrl.getPreferences()).toEqual(DEFAULT_A11Y_PREFERENCES);
    ctrl.stop();

    const ctrl2 = attachA11ySettings(app, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: {
        getItem() {
          throw new Error('QuotaExceededError');
        },
      },
    });
    expect(ctrl2.getPreferences()).toEqual(DEFAULT_A11Y_PREFERENCES);
    ctrl2.stop();
  });

  it('applies partial CHANGE patches without clobbering active settings and rejects arrays/clones mutations', () => {
    const env = createFakeDomEnv();
    const { app } = makeStubApp();
    const ctrl = attachA11ySettings(app, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: {
        getItem: () =>
          JSON.stringify({
            uiScale: 1.5,
            highContrast: true,
            reducedMotion: true,
            captionScale: 1.4,
          }),
      },
    });

    // External callers cannot mutate controller state via getPreferences() or event payload objects.
    const leaked = ctrl.getPreferences() as { uiScale: number };
    leaked.uiScale = 0.75;
    expect(ctrl.getPreferences().uiScale).toBe(1.5);

    const activateDetail = env.dispatched.find((d) => d.type === A11Y_SETTINGS_EVENT)?.detail as {
      preferences: { highContrast: boolean };
    };
    activateDetail.preferences.highContrast = false;
    expect(ctrl.getPreferences().highContrast).toBe(true);

    // Partial update preserves existing uiScale/highContrast/reducedMotion/captionScale and applies motor settings.
    env.doc.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, {
        detail: {
          monoAudio: true,
          effectsGain: 0.4,
          holdToToggleInput: true,
          surveyAimAssist: 'gentle',
          oneHandedPreset: 'right-hand',
        },
      }),
    );
    expect(ctrl.getPreferences()).toEqual({
      ...DEFAULT_A11Y_PREFERENCES,
      uiScale: 1.5,
      highContrast: true,
      reducedMotion: true,
      captionScale: 1.4,
      monoAudio: true,
      effectsGain: 0.4,
      holdToToggleInput: true,
      surveyAimAssist: 'gentle',
      oneHandedPreset: 'right-hand',
    });
    expect(env.attrs.get('data-aw-hold-toggle')).toBe('true');
    expect(env.attrs.get('data-aw-survey-assist')).toBe('gentle');
    expect(env.attrs.get('data-aw-one-handed')).toBe('right-hand');

    // Malformed payloads (array / null / primitive) are ignored safely.
    env.doc.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: [1, 2] as unknown }),
    );
    env.doc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: 'invalid' }));
    expect(ctrl.getPreferences().uiScale).toBe(1.5);
    expect(ctrl.getPreferences().monoAudio).toBe(true);

    ctrl.stop();
  });

  it('replays READY and distinct ring swaps, syncs cross-tab storage, and tears down idempotently', () => {
    const env = createFakeDomEnv({ reducedMotion: true });
    const stub = makeStubApp('amber-reach');
    const applied: A11yPreferences[] = [];

    const ctrl = attachA11ySettings(stub.app, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: null,
      onApplyPreferences: (p) => applied.push(p),
    });
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(1);

    // Same ring name or null spec must not spam duplicate activation broadcasts.
    stub.emitRing(null);
    stub.emitRing('amber-reach');
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(1);

    // Genuine ring switch triggers activation replay.
    stub.emitRing('pale-ash');
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(2);

    // Cross-tab storage update syncs live tokens and broadcasts updated preferences; unrelated keys ignore.
    env.win.dispatchStorage({ key: 'unrelated.key', newValue: '{}' });
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(2);

    env.win.dispatchStorage({
      key: A11Y_SETTINGS_STORAGE_KEY,
      newValue: JSON.stringify({
        uiScale: 1.75,
        captionScale: 1.6,
        monoAudio: true,
        holdToToggleInput: true,
        surveyAimAssist: 'wide',
        oneHandedPreset: 'left-hand',
      }),
    });
    expect(ctrl.getPreferences().uiScale).toBe(1.75);
    expect(ctrl.getPreferences().monoAudio).toBe(true);
    expect(ctrl.getPreferences().reducedMotion).toBe(true);
    expect(ctrl.getPreferences().holdToToggleInput).toBe(true);
    expect(ctrl.getPreferences().surveyAimAssist).toBe('wide');
    expect(ctrl.getPreferences().oneHandedPreset).toBe('left-hand');
    expect(env.attrs.get('data-aw-hold-toggle')).toBe('true');
    expect(env.attrs.get('data-aw-survey-assist')).toBe('wide');
    expect(env.attrs.get('data-aw-one-handed')).toBe('left-hand');
    expect(env.props.get('--aw-caption-scale')).toBe('1.6');
    expect(env.props.get('--aw-ui-scale')).toBe('1.75');
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(3);

    // Clearing key in another tab falls back cleanly to defaults + OS reducedMotion.
    env.win.dispatchStorage({ key: A11Y_SETTINGS_STORAGE_KEY, newValue: null });
    expect(ctrl.getPreferences()).toEqual({
      ...DEFAULT_A11Y_PREFERENCES,
      reducedMotion: true,
    });
    expect(env.attrs.has('data-aw-hold-toggle')).toBe(false);
    expect(env.attrs.has('data-aw-survey-assist')).toBe(false);
    expect(env.attrs.has('data-aw-one-handed')).toBe(false);
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(4);

    // Late-mount READY replays latest active preferences.
    env.doc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_READY_EVENT));
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(5);

    // stop() cleans all listeners/tokens and subsequent stop() or events are complete no-ops.
    ctrl.stop();
    const countAfterStop = env.dispatched.length;
    ctrl.stop();
    expect(env.dispatched).toHaveLength(countAfterStop);
    expect(env.docListeners.get(A11Y_SETTINGS_READY_EVENT)?.size ?? 0).toBe(0);
    expect(env.docListeners.get(A11Y_SETTINGS_CHANGE_EVENT)?.size ?? 0).toBe(0);
    expect(env.winListeners.get('storage')?.size ?? 0).toBe(0);
    expect(stub.ringListeners.size).toBe(0);
    expect(env.attrs.has('data-aw-reduced-motion')).toBe(false);
    expect(env.attrs.has('data-aw-soften-flashes')).toBe(false);
    expect(env.attrs.has('data-aw-hold-toggle')).toBe(false);
    expect(env.attrs.has('data-aw-survey-assist')).toBe(false);
    expect(env.attrs.has('data-aw-one-handed')).toBe(false);
    expect(env.props.has('--aw-caption-scale')).toBe(false);
    expect(env.props.has('--aw-ui-scale')).toBe(false);

    stub.emitRing('verdant-halo');
    env.doc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_READY_EVENT));
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(6);
    expect(applied.length).toBeGreaterThanOrEqual(3);
  });

  it('handles live preference updates well within Rule-9 CPU budget', async () => {
    const env = createFakeDomEnv();
    const { app } = makeStubApp();
    const ctrl = attachA11ySettings(app, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: null,
    });
    const evA = new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, {
      detail: { monoAudio: true, effectsGain: 0.6, captionScale: 1.25 },
    });
    const evB = new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, {
      detail: { monoAudio: false, effectsGain: 0.9, captionScale: 1.0 },
    });
    const batch = 200;
    let flip = false;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          flip = !flip;
          env.doc.dispatchEvent(flip ? evA : evB);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perEventMs = m.normalisedMs / batch;
    console.log(
      `[web-a11y-settings] onChange=${perEventMs.toFixed(5)} ms/event (raw=${(m.ms / batch).toFixed(5)} ms, budget 0.50 ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: < 0.50 ms/event; CI uses 10x ceiling (5.0 ms) per Rule 9.
    expect(perEventMs).toBeLessThan(5.0);
    ctrl.stop();
  });

  it('ignores prototype-pollution patch keys, syncs OS matchMedia changes safely, and survives throwing cleanup hooks', () => {
    const env = createFakeDomEnv({ reducedMotion: false });
    const mqListeners = new Set<(ev: MediaQueryListEvent) => void>();
    env.win.matchMedia = ((query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: (_type: string, fn: (ev: MediaQueryListEvent) => void) => {
          mqListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: (ev: MediaQueryListEvent) => void) => {
          mqListeners.delete(fn);
        },
      }) as unknown as MediaQueryList) as typeof env.win.matchMedia;

    const throwingApp = {
      spec: { name: 'amber-reach' },
      onRingChange: () => () => {
        throw new Error('unsub failed');
      },
    } as unknown as App;

    const ctrl = attachA11ySettings(throwingApp, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: null,
    });

    // Malicious prototype patch keys must never mutate Object prototype or parsed output.
    const malicious = JSON.parse('{"__proto__":{"polluted":true},"highContrast":true}') as Record<
      string,
      unknown
    >;
    env.doc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: malicious }));
    expect(ctrl.getPreferences().highContrast).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

    // Live OS reduced-motion change updates preferences when no explicit override was set.
    for (const fn of mqListeners) {
      fn({ matches: true } as MediaQueryListEvent);
    }
    expect(ctrl.getPreferences().reducedMotion).toBe(true);
    expect(env.attrs.get('data-aw-reduced-motion')).toBe('true');

    // Explicit user override prevents later OS media changes from clobbering it.
    env.doc.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: { reducedMotion: false } }),
    );
    for (const fn of mqListeners) {
      fn({ matches: true } as MediaQueryListEvent);
    }
    expect(ctrl.getPreferences().reducedMotion).toBe(false);

    // Even if unsubRing throws, stop() must clear every DOM attribute and media listener cleanly.
    expect(() => ctrl.stop()).not.toThrow();
    expect(mqListeners.size).toBe(0);
    expect(env.attrs.has('data-aw-reduced-motion')).toBe(false);
    expect(env.props.has('--aw-caption-scale')).toBe(false);
    expect(env.docListeners.get(A11Y_SETTINGS_CHANGE_EVENT)?.size ?? 0).toBe(0);
  });

  it('guards nullish opts and isolates throwing onApplyPreferences, dispatchEvent, and teardown steps', () => {
    const env = createFakeDomEnv();
    const { app } = makeStubApp();
    // Nullish opts must not throw.
    const ctrlNull = attachA11ySettings(
      app,
      null as unknown as Parameters<typeof attachA11ySettings>[1],
    );
    expect(ctrlNull.getPreferences()).toBeDefined();
    ctrlNull.stop();

    const throwingApp = {
      spec: { name: 'amber-reach' },
      onRingChange: () => () => {
        throw new Error('unsub boom');
      },
    } as unknown as App;
    let shouldThrowDispatch = false;
    const hostileDoc = {
      ...env.doc,
      dispatchEvent(ev: Event) {
        if (shouldThrowDispatch) throw new Error('dispatch boom');
        return env.doc.dispatchEvent(ev);
      },
    } as unknown as Document;

    const ctrl = attachA11ySettings(throwingApp, {
      doc: hostileDoc,
      win: env.win as unknown as Window,
      storage: null,
      onApplyPreferences: () => {
        throw new Error('apply boom');
      },
    });
    expect(env.dispatched.filter((d) => d.type === A11Y_SETTINGS_EVENT)).toHaveLength(1);

    shouldThrowDispatch = true;
    expect(() => ctrl.stop()).not.toThrow();
    expect(env.docListeners.get(A11Y_SETTINGS_READY_EVENT)?.size ?? 0).toBe(0);
    expect(env.docListeners.get(A11Y_SETTINGS_CHANGE_EVENT)?.size ?? 0).toBe(0);
    expect(env.winListeners.get('storage')?.size ?? 0).toBe(0);
    expect(env.props.has('--aw-caption-scale')).toBe(false);
  });

  it('caps oversized storage payloads before JSON.parse, enforces own-property reducedMotion, filters storageArea, and isolates throwing addEventListener/onRingChange', () => {
    const env = createFakeDomEnv({ reducedMotion: true });
    let mediaHandler: ((ev: MediaQueryListEvent) => void) | null = null;
    let throwMediaAdd = true;
    env.win.matchMedia = ((query: string) =>
      ({
        matches: true,
        media: query,
        addEventListener: (_type: string, fn: (ev: MediaQueryListEvent) => void) => {
          if (throwMediaAdd) throw new Error('media add boom');
          mediaHandler = fn;
        },
        removeEventListener: () => {},
      }) as unknown as MediaQueryList) as typeof env.win.matchMedia;

    const throwingRingApp = {
      spec: { name: 'amber-reach' },
      onRingChange() {
        throw new Error('onRingChange boom');
      },
    } as unknown as App;

    const myStorage = {
      getItem: () => 'x'.repeat(MAX_A11Y_PREFERENCES_BYTES + 1),
    };
    const otherStorage = { getItem: () => null } as unknown as Storage;

    // Oversized storage payload falls back cleanly to defaults + OS reducedMotion; throwing media/ring setup isolated.
    const ctrl = attachA11ySettings(throwingRingApp, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: myStorage,
    });
    expect(ctrl.getPreferences().reducedMotion).toBe(true);

    // Storage event from a different storageArea (e.g. sessionStorage) is ignored.
    env.win.dispatchStorage({
      key: A11Y_SETTINGS_STORAGE_KEY,
      newValue: JSON.stringify({ uiScale: 1.75 }),
      storageArea: otherStorage,
    });
    expect(ctrl.getPreferences().uiScale).toBe(DEFAULT_A11Y_PREFERENCES.uiScale);

    // Inherited reducedMotion on change event detail does NOT set explicitReducedMotion override.
    ctrl.stop();
    throwMediaAdd = false;
    const ctrl2 = attachA11ySettings(makeStubApp().app, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: null,
    });
    const inheritedDetail = Object.create({ reducedMotion: false }) as Record<string, unknown>;
    inheritedDetail.highContrast = true;
    env.doc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: inheritedDetail }));
    expect(ctrl2.getPreferences().highContrast).toBe(true);
    // OS media change still takes effect (and nullish media event never throws).
    const handler = mediaHandler as ((ev: MediaQueryListEvent) => void) | null;
    expect(() => handler?.(null as unknown as MediaQueryListEvent)).not.toThrow();
    expect(ctrl2.getPreferences().reducedMotion).toBe(false);
    ctrl2.stop();

    // Multi-byte UTF-8 payload exceeding MAX_A11Y_PREFERENCES_BYTES (even when UTF-16 length <= 16384) is rejected safely,
    // and throwing StorageEvent getters never crash onStorage.
    const utf8Oversized = JSON.stringify({
      highContrast: true,
      pad: '€'.repeat(6_000), // 6,000 chars = 18,000 UTF-8 bytes > 16,384
    });
    expect(utf8Oversized.length).toBeLessThanOrEqual(16_384);
    const ctrl3 = attachA11ySettings(makeStubApp().app, {
      doc: env.doc,
      win: env.win as unknown as Window,
      storage: { getItem: () => utf8Oversized },
    });
    expect(ctrl3.getPreferences().highContrast).toBe(false);
    const throwingStorageEv = {} as Partial<StorageEvent>;
    Object.defineProperty(throwingStorageEv, 'storageArea', {
      get() {
        throw new Error('cross-realm storageArea boom');
      },
    });
    expect(() => env.win.dispatchStorage(throwingStorageEv)).not.toThrow();
    ctrl3.stop();
  });
});

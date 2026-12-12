import {
  getActiveLocale,
  resolveSupportedLocale,
  SUPPORTED_LOCALES,
  setActiveLocale,
  t,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import uiI18nFlag, { UI_I18N_FLAG } from '../flags/ui-i18n.ts';
import { SAVE_SPECS } from '../save-registry/stores.ts';
import { attachUiI18n } from './boot.ts';
import {
  applyDocumentLocale,
  LOCALE_CHANGE_EVENT,
  LOCALE_STORAGE_KEY,
  type LocaleStorageLike,
  loadLocalePreference,
  parseLocalePreference,
  saveLocalePreference,
} from './locale-store.ts';

afterEach(async () => {
  await setActiveLocale('en');
  await vi.dynamicImportSettled();
});

function createFakeDocWin() {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const events: Array<{ target: string; type: string; detail: unknown }> = [];

  const documentElement = { lang: '', dir: '' };
  const fakeDoc = {
    documentElement,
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
    dispatchEvent(ev: CustomEvent) {
      events.push({ target: 'doc', type: ev.type, detail: ev.detail });
      for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  } as unknown as Document;

  const fakeWin = {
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
    dispatchEvent(ev: Event) {
      const detail = 'detail' in ev ? (ev as CustomEvent).detail : undefined;
      events.push({ target: 'win', type: ev.type, detail });
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  } as unknown as Window;

  return { fakeDoc, fakeWin, documentElement, events };
}

describe('flags/ui-i18n + save-registry registration (#5261)', () => {
  it('registers ?flags=ui-i18n lazily and registers arcward.locale.v1 in SAVE_SPECS', () => {
    expect(uiI18nFlag.name).toBe(UI_I18N_FLAG);
    expect(UI_I18N_FLAG).toBe('ui-i18n');
    expect(uiI18nFlag.task).toBe('web-i18n-picker');

    const localeSpec = SAVE_SPECS.find((s) => s.name === 'locale');
    expect(localeSpec?.owner).toBe('apps/web/src/i18n');
    expect(localeSpec?.locations[0]).toEqual({ area: 'local', name: LOCALE_STORAGE_KEY });

    // Immediate teardown before dynamic import resolves must stay safe.
    const cleanup = uiI18nFlag.apply?.({} as App);
    expect(typeof cleanup).toBe('function');
    cleanup?.();
  });
});

describe('locale-store persistence & safety', () => {
  it('parses preferences safely and handles SecurityError / QuotaExceededError without throwing', () => {
    expect(parseLocalePreference(null)).toBe('auto');
    expect(parseLocalePreference('auto')).toBe('auto');
    expect(parseLocalePreference('de-AT')).toBe('de');
    expect(parseLocalePreference('JA')).toBe('ja');
    expect(parseLocalePreference('pt-BR')).toBe('auto');

    const throwingStore: LocaleStorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(loadLocalePreference(throwingStore)).toBe('auto');
    expect(saveLocalePreference('de', throwingStore)).toBe(false);

    const { fakeDoc, documentElement } = createFakeDocWin();
    expect(applyDocumentLocale(fakeDoc, 'ja')).toBe('ltr');
    expect(documentElement.lang).toBe('ja');
    expect(documentElement.dir).toBe('ltr');
  });
});

describe('attachUiI18n lifecycle & mirror parity', () => {
  it('hydrates stored preference, switches locales cleanly, reacts to storage events, and restores on stop()', async () => {
    const map = new Map<string, string>([[LOCALE_STORAGE_KEY, 'de']]);
    const storage: LocaleStorageLike = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    };
    const { fakeDoc, fakeWin, documentElement, events } = createFakeDocWin();

    expect(SUPPORTED_LOCALES).toEqual(['en', 'es', 'fr', 'de', 'ja']);
    expect(resolveSupportedLocale('auto', ['fr-CA', 'en-US'])).toBe('fr');

    const ctrl = attachUiI18n(undefined, {
      doc: fakeDoc,
      win: fakeWin,
      storage,
      navigatorLanguages: ['es-MX', 'en-US'],
    });

    await ctrl.ready;
    expect(ctrl.getPreference()).toBe('de');
    expect(ctrl.getLocale()).toBe('de');
    expect(getActiveLocale()).toBe('de');
    expect(documentElement.lang).toBe('de');
    expect(documentElement.dir).toBe('ltr');
    expect(t('options.language')).toBe('Sprache');
    expect(events.some((e) => e.target === 'win' && e.type === LOCALE_CHANGE_EVENT)).toBe(true);

    // Explicit switch to Japanese persists cleanly.
    const nextJa = await ctrl.setPreference('ja');
    expect(nextJa).toBe('ja');
    expect(map.get(LOCALE_STORAGE_KEY)).toBe('ja');
    expect(documentElement.lang).toBe('ja');
    expect(t('options.title')).toBe('設定');

    // Switching back to `'auto'` falls back to navigatorLanguages (`es-MX` -> `es`).
    const autoLoc = await ctrl.setPreference('auto');
    expect(autoLoc).toBe('es');
    expect(map.get(LOCALE_STORAGE_KEY)).toBe('auto');
    expect(documentElement.lang).toBe('es');
    expect(t('options.title')).toBe('Opciones');

    // Cross-tab storage sync updates live.
    fakeWin.dispatchEvent({
      type: 'storage',
      key: LOCALE_STORAGE_KEY,
      newValue: 'fr',
    } as unknown as Event);
    // The storage handler loads the locale asynchronously, so wait for the outcome rather than a fixed delay.
    await vi.waitFor(() => expect(ctrl.getLocale()).toBe('fr'));
    expect(t('help.title')).toBe('Aide');

    // Idempotent stop restores initial document attributes cleanly.
    ctrl.stop();
    ctrl.stop();
    expect(documentElement.lang).toBe('');
    expect(documentElement.dir).toBe('');
  });
});

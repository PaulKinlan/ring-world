// Boot & lifecycle attachment for `?flags=ui-i18n` (`#5261`, design 63).
// Hydrates saved locale preference (`arcward.locale.v1`), registers lazy locale packs,
// updates `<html lang>` & `<html dir>`, mounts the Options Language picker & live UI translator,
// emits `arcward:locale-change`, and cleans up completely on `stop()`.
import type { App } from '../app.ts';
import { createDomI18nBridge } from './dom-translator.ts';
import {
  applyDocumentLocale,
  emitLocaleChangeEvent,
  LOCALE_STORAGE_KEY,
  type LocaleStorageLike,
  loadLocalePreference,
  parseLocalePreference,
  saveLocalePreference,
} from './locale-store.ts';
import {
  getActiveLocale,
  type LocalePreference,
  onLocaleChange,
  registerDefaultLocaleLoaders,
  resolveSupportedLocale,
  type SupportedLocale,
  setActiveLocale,
} from './ui-i18n-mirror.ts';

export interface AttachUiI18nOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: LocaleStorageLike | null;
  readonly navigatorLanguages?: readonly string[];
}

export interface UiI18nController {
  readonly ready: Promise<SupportedLocale>;
  getPreference(): LocalePreference;
  getLocale(): SupportedLocale;
  setPreference(preference: LocalePreference): Promise<SupportedLocale>;
  refreshDom(): void;
  stop(): void;
}

/** Attaches UI localization & the Options Language selector for `?flags=ui-i18n`. */
export function attachUiI18n(_app?: App, opts: AttachUiI18nOptions = {}): UiI18nController {
  const doc =
    opts.doc === undefined ? (typeof document !== 'undefined' ? document : null) : opts.doc;
  const win = opts.win === undefined ? (typeof window !== 'undefined' ? window : null) : opts.win;
  const storage = opts.storage;

  const initialLang = doc?.documentElement?.lang ?? '';
  const initialDir = doc?.documentElement?.dir ?? '';
  let stopped = false;
  let applySeq = 0;

  registerDefaultLocaleLoaders();

  let preference: LocalePreference = loadLocalePreference(storage);
  let active: SupportedLocale = resolveSupportedLocale(preference, opts.navigatorLanguages);

  const domBridge = doc
    ? createDomI18nBridge({
        doc,
        getState: () => ({ preference, locale: active }),
        onSelectPreference: (nextPref) => {
          void applyPreference(nextPref, true);
        },
      })
    : null;

  async function applyPreference(
    nextPref: LocalePreference,
    persist: boolean,
  ): Promise<SupportedLocale> {
    if (stopped) return active;
    const seq = ++applySeq;
    const normalized = parseLocalePreference(nextPref);
    preference = normalized;
    if (persist) saveLocalePreference(normalized, storage);

    const targetLocale = resolveSupportedLocale(normalized, opts.navigatorLanguages);
    await setActiveLocale(targetLocale);
    if (stopped || seq !== applySeq) return active;

    active = getActiveLocale();
    const dir = applyDocumentLocale(doc, active);
    domBridge?.refresh();

    const detail = { preference, locale: active, dir };
    emitLocaleChangeEvent(win, detail);
    emitLocaleChangeEvent(doc, detail);
    return active;
  }

  const unsubLocale = onLocaleChange((locale) => {
    if (stopped) return;
    active = locale;
    applyDocumentLocale(doc, locale);
    domBridge?.refresh();
  });

  const onStorage = (ev: StorageEvent): void => {
    if (stopped || ev.key !== LOCALE_STORAGE_KEY) return;
    void applyPreference(parseLocalePreference(ev.newValue), false);
  };
  win?.addEventListener?.('storage', onStorage as EventListener);

  const ready = applyPreference(preference, false);

  return {
    ready,
    getPreference() {
      return preference;
    },
    getLocale() {
      return active;
    },
    setPreference(nextPref) {
      return applyPreference(nextPref, true);
    },
    refreshDom() {
      domBridge?.refresh();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      applySeq++;
      unsubLocale();
      win?.removeEventListener?.('storage', onStorage as EventListener);
      domBridge?.stop();
      if (doc?.documentElement) {
        doc.documentElement.lang = initialLang;
        doc.documentElement.dir = initialDir;
      }
    },
  };
}

// Persistence & document sync helpers for UI localization (`#5261`, design 63).
import {
  isSupportedLocale,
  type LocaleDirection,
  type LocalePreference,
  localeDirection,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './ui-i18n-mirror.ts';

/** Canonical `localStorage` key registered in `apps/web/src/save-registry/stores.ts`. */
export const LOCALE_STORAGE_KEY = 'arcward.locale.v1';
export const LOCALE_CHANGE_EVENT = 'arcward:locale-change';

export interface LocaleChangeDetail {
  readonly preference: LocalePreference;
  readonly locale: SupportedLocale;
  readonly dir: LocaleDirection;
}

export type LocaleStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Parses a stored preference string (`'auto'` or a supported locale code). */
export function parseLocalePreference(raw: unknown): LocalePreference {
  if (typeof raw !== 'string') return 'auto';
  const trimmed = raw.trim().toLowerCase().replace(/_/g, '-');
  if (!trimmed || trimmed === 'auto') return 'auto';
  if (isSupportedLocale(trimmed)) return trimmed;
  const dash = trimmed.indexOf('-');
  if (dash > 0) {
    const primary = trimmed.slice(0, dash);
    if (isSupportedLocale(primary)) return primary;
  }
  return 'auto';
}

/** Reads the saved locale preference from `localStorage`, defaulting safely to `'auto'`. */
export function loadLocalePreference(storage?: LocaleStorageLike | null): LocalePreference {
  const store = storage === undefined ? readDefaultStorage() : storage;
  if (!store) return 'auto';
  try {
    return parseLocalePreference(store.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

/** Saves a locale preference to `localStorage` without throwing on quota or privacy locks. */
export function saveLocalePreference(
  preference: LocalePreference,
  storage?: LocaleStorageLike | null,
): boolean {
  const store = storage === undefined ? readDefaultStorage() : storage;
  if (!store) return false;
  const normalized = parseLocalePreference(preference);
  try {
    store.setItem(LOCALE_STORAGE_KEY, normalized);
    return true;
  } catch {
    return false;
  }
}

/** Applies `<html lang>` and `<html dir>` cleanly. */
export function applyDocumentLocale(
  doc: Pick<Document, 'documentElement'> | null | undefined,
  locale: SupportedLocale,
): LocaleDirection {
  const safeLocale = isSupportedLocale(locale) ? locale : SUPPORTED_LOCALES[0];
  const dir = localeDirection(safeLocale);
  const root = doc?.documentElement;
  if (root) {
    if (root.lang !== safeLocale) root.lang = safeLocale;
    if (root.dir !== dir) root.dir = dir;
  }
  return dir;
}

/** Dispatches `arcward:locale-change` on `win` and/or `doc` so mounted UI listeners react live. */
export function emitLocaleChangeEvent(
  target: Pick<EventTarget, 'dispatchEvent'> | null | undefined,
  detail: LocaleChangeDetail,
): void {
  if (!target || typeof target.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
    return;
  }
  try {
    target.dispatchEvent(new CustomEvent<LocaleChangeDetail>(LOCALE_CHANGE_EVENT, { detail }));
  } catch {
    // Detached/closing contexts can ignore custom event dispatch failures.
  }
}

function readDefaultStorage(): LocaleStorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

// Zero-dependency UI i18n runtime (design 63, docs/tasks/ui-i18n-core.md, #5245).
// English ('en') stays synchronous with zero eager ICU initialization; non-English packs
// load lazily on demand via `registerLocaleLoader`.
import { EN_MESSAGES } from './en.ts';
import {
  type LocaleChangeListener,
  type LocaleDirection,
  type LocaleLoader,
  type LocaleLoaderResult,
  type LocalePreference,
  type MessageKey,
  type MessageVars,
  type PartialMessageCatalog,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './types.ts';

const SUPPORTED_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);
const RTL_LOCALES: ReadonlySet<string> = new Set(['ar', 'he', 'fa', 'ur']);

const catalogs = new Map<SupportedLocale, PartialMessageCatalog>([['en', EN_MESSAGES]]);
const loaders = new Map<SupportedLocale, LocaleLoader>();
const listeners = new Set<LocaleChangeListener>();

let activeLocale: SupportedLocale = 'en';
let requestSeq = 0;

/** Type guard for supported UI locales. */
export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && SUPPORTED_SET.has(value);
}

/** Text direction (`'ltr' | 'rtl'`) for a locale (RTL groundwork per design 63). */
export function localeDirection(locale: SupportedLocale): LocaleDirection {
  return RTL_LOCALES.has(locale) ? 'rtl' : 'ltr';
}

function matchLocaleTag(raw: unknown): SupportedLocale | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const normalized = trimmed.toLowerCase().replace(/_/g, '-');
  if (SUPPORTED_SET.has(normalized)) return normalized as SupportedLocale;
  const dash = normalized.indexOf('-');
  if (dash > 0) {
    const primary = normalized.slice(0, dash);
    if (SUPPORTED_SET.has(primary)) return primary as SupportedLocale;
  }
  return null;
}

function readNavigatorLanguages(): readonly string[] {
  const nav = (globalThis as { navigator?: { languages?: readonly string[]; language?: string } })
    .navigator;
  if (!nav) return [];
  if (Array.isArray(nav.languages) && nav.languages.length > 0) return nav.languages;
  if (typeof nav.language === 'string' && nav.language.length > 0) return [nav.language];
  return [];
}

/**
 * Resolves a player preference (`'auto'` or a BCP-47 tag) and optional `navigatorLanguages`
 * list into a `SupportedLocale`, checking exact match then primary language subtag, falling
 * back to `'en'`.
 */
export function resolveSupportedLocale(
  preference: LocalePreference | string | null | undefined,
  navigatorLanguages?: readonly string[],
): SupportedLocale {
  if (typeof preference === 'string') {
    const trimmed = preference.trim();
    if (trimmed.length > 0 && trimmed.toLowerCase() !== 'auto') {
      return matchLocaleTag(trimmed) ?? 'en';
    }
  }
  const candidates = navigatorLanguages ?? readNavigatorLanguages();
  for (let i = 0; i < candidates.length; i++) {
    const matched = matchLocaleTag(candidates[i]);
    if (matched !== null) return matched;
  }
  return 'en';
}

/** Returns the currently active UI locale. */
export function getActiveLocale(): SupportedLocale {
  return activeLocale;
}

/** Registers a lazy dynamic-import loader for a locale pack. */
export function registerLocaleLoader(locale: SupportedLocale, loader: LocaleLoader): void {
  if (!isSupportedLocale(locale) || typeof loader !== 'function') return;
  loaders.set(locale, loader);
}

/** Synchronously registers a message catalog for a locale (merges/replaces that locale's pack). */
export function registerLocaleMessages(
  locale: SupportedLocale,
  messages: PartialMessageCatalog,
): void {
  if (!isSupportedLocale(locale) || !messages || typeof messages !== 'object') return;
  catalogs.set(locale, messages);
}

function extractCatalog(
  loaded: LocaleLoaderResult | null | undefined,
): PartialMessageCatalog | null {
  if (!loaded || typeof loaded !== 'object') return null;
  if ('default' in loaded && loaded.default && typeof loaded.default === 'object') {
    return loaded.default;
  }
  return loaded as PartialMessageCatalog;
}

function emitLocaleChange(locale: SupportedLocale): void {
  if (listeners.size === 0) return;
  // Snapshot so unsubscribing inside a listener never skips remaining listeners.
  const snapshot = Array.from(listeners);
  for (let i = 0; i < snapshot.length; i++) {
    try {
      snapshot[i]?.(locale);
    } catch {
      // Isolate throwing listeners so remaining UI surfaces still refresh.
    }
  }
}

/**
 * Activates `locale`, lazily loading its message pack if registered and not yet cached.
 * Concurrent calls are race-safe: only the latest call commits and notifies listeners.
 */
export async function setActiveLocale(locale: SupportedLocale): Promise<void> {
  const target = resolveSupportedLocale(locale);
  const seq = ++requestSeq;

  if (!catalogs.has(target)) {
    const loader = loaders.get(target);
    if (loader) {
      try {
        const result = await loader();
        const catalog = extractCatalog(result);
        if (catalog) catalogs.set(target, catalog);
      } catch {
        // Failed chunk loads degrade gracefully to EN_MESSAGES without throwing.
      }
      if (seq !== requestSeq) return;
    }
  }

  const changed = activeLocale !== target;
  activeLocale = target;
  if (changed) emitLocaleChange(target);
}

/** Subscribes to active locale changes. Returns an idempotent unsubscribe callback. */
export function onLocaleChange(listener: LocaleChangeListener): () => void {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Single-pass linear `{name}` interpolator (zero regex backtracking, never re-expands
 * substituted values, leaves unknown `{name}` tokens intact).
 */
export function interpolateMessage(template: string, vars?: MessageVars): string {
  if (!vars) return template;
  const firstOpen = template.indexOf('{');
  if (firstOpen === -1) return template;

  let out = '';
  let cursor = 0;
  let open = firstOpen;
  while (open !== -1) {
    const close = template.indexOf('}', open + 1);
    if (close === -1) break;
    const token = template.slice(open + 1, close);
    if (token.length > 0 && Object.hasOwn(vars, token)) {
      const value = vars[token];
      if (value !== undefined) {
        out += template.slice(cursor, open) + String(value);
        cursor = close + 1;
        open = template.indexOf('{', cursor);
        continue;
      }
    }
    open = template.indexOf('{', open + 1);
  }
  return cursor === 0 ? template : out + template.slice(cursor);
}

/** Looks up `key` in a specific `locale` catalog with English and key-literal fallback. */
export function tForLocale(locale: SupportedLocale, key: MessageKey, vars?: MessageVars): string {
  const catalog = catalogs.get(locale);
  const raw =
    (catalog && Object.hasOwn(catalog, key) ? catalog[key] : undefined) ??
    (Object.hasOwn(EN_MESSAGES, key) ? EN_MESSAGES[key] : undefined) ??
    String(key);
  return vars ? interpolateMessage(raw, vars) : raw;
}

/**
 * Looks up `key` in the active locale catalog, falling back to `EN_MESSAGES` and then the
 * key literal, applying optional `{var}` interpolation. Never throws or returns `undefined`.
 */
export function t(key: MessageKey, vars?: MessageVars): string {
  const catalog = catalogs.get(activeLocale);
  const raw =
    (catalog && Object.hasOwn(catalog, key) ? catalog[key] : undefined) ??
    (Object.hasOwn(EN_MESSAGES, key) ? EN_MESSAGES[key] : undefined) ??
    String(key);
  return vars ? interpolateMessage(raw, vars) : raw;
}

/** Resets runtime catalogs, loaders, listeners, and active locale back to `'en'` (for tests). */
export function resetI18nForTests(): void {
  requestSeq++;
  activeLocale = 'en';
  catalogs.clear();
  catalogs.set('en', EN_MESSAGES);
  loaders.clear();
  listeners.clear();
}

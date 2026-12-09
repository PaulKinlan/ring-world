// Runtime controller for `?flags=a11y-settings` (`docs/tasks/web-a11y-settings-flag.md`, #1364):
// hydrates persisted accessibility preferences (`arcward.a11y.v1`) directly via `@arcward/ui`,
// seeds `reducedMotion` from OS `(prefers-reduced-motion: reduce)` when unset, relays
// `A11Y_SETTINGS_EVENT`, applies live root tokens, and tears down cleanly on `stop()`.
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  A11Y_SETTINGS_READY_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  type A11yPreferences,
  DEFAULT_A11Y_PREFERENCES,
  normalizeA11yPreferences,
} from '@arcward/ui';
import type { App } from '../app.ts';

export interface AttachA11ySettingsOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly onApplyPreferences?: (prefs: A11yPreferences) => void;
}

export interface A11ySettingsController {
  stop(): void;
  getPreferences(): A11yPreferences;
}

function prefersReducedMotion(win: Window | undefined): boolean {
  if (typeof win?.matchMedia !== 'function') return false;
  try {
    return Boolean(win.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);
}

function parsePreferencesRaw(
  raw: string | null | undefined,
  win: Window | undefined,
): A11yPreferences {
  const osReduced = prefersReducedMotion(win);
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isPlainRecord(parsed)) {
        const normalized = normalizeA11yPreferences(parsed);
        if (typeof parsed.reducedMotion !== 'boolean' && osReduced) {
          return { ...normalized, reducedMotion: true };
        }
        return normalized;
      }
    } catch {
      // Malformed JSON falls back to defaults + OS reduced-motion preference.
    }
  }
  return {
    ...DEFAULT_A11Y_PREFERENCES,
    reducedMotion: osReduced,
  };
}

function resolveInitialPreferences(
  win: Window | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): A11yPreferences {
  let raw: string | null = null;
  if (storage && typeof storage.getItem === 'function') {
    try {
      raw = storage.getItem(A11Y_SETTINGS_STORAGE_KEY);
    } catch {
      raw = null;
    }
  }
  return parsePreferencesRaw(raw, win);
}

function mergePreferencesPatch(
  base: A11yPreferences,
  patch: Record<string, unknown>,
): A11yPreferences {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return normalizeA11yPreferences(merged);
}

function preferencesEqual(a: A11yPreferences, b: A11yPreferences): boolean {
  return (
    a.uiScale === b.uiScale &&
    a.highContrast === b.highContrast &&
    a.reducedMotion === b.reducedMotion &&
    a.softenFlashes === b.softenFlashes &&
    a.captionScale === b.captionScale &&
    a.monoAudio === b.monoAudio &&
    a.ambienceGain === b.ambienceGain &&
    a.effectsGain === b.effectsGain &&
    a.uiGain === b.uiGain
  );
}

function createA11yEvent(type: string, detail: unknown): Event {
  if (typeof CustomEvent === 'function') {
    return new CustomEvent(type, { detail });
  }
  return { type, detail } as unknown as Event;
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Teardown and external listener errors must never break remaining cleanup or state updates.
  }
}

function applyDocumentAccessibilityTokens(doc: Document | undefined, prefs: A11yPreferences): void {
  const rootEl = doc?.documentElement;
  if (!rootEl) return;
  safeCall(() => rootEl.style?.setProperty?.('--aw-caption-scale', String(prefs.captionScale)));
  if (prefs.softenFlashes) {
    safeCall(() => rootEl.setAttribute?.('data-aw-soften-flashes', 'true'));
  } else {
    safeCall(() => rootEl.removeAttribute?.('data-aw-soften-flashes'));
  }
  if (prefs.reducedMotion) {
    safeCall(() => rootEl.setAttribute?.('data-aw-reduced-motion', 'true'));
  } else {
    safeCall(() => rootEl.removeAttribute?.('data-aw-reduced-motion'));
  }
}

export function attachA11ySettings(
  app: App,
  opts: AttachA11ySettingsOptions = {},
): A11ySettingsController {
  const safeOpts: AttachA11ySettingsOptions = opts ?? {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let storage: Pick<Storage, 'getItem'> | null | undefined = safeOpts.storage;
  if (storage === undefined) {
    try {
      storage = win?.localStorage ?? null;
    } catch {
      storage = null;
    }
  }

  let stopped = false;
  let prefs = resolveInitialPreferences(win, storage);
  let lastRing = app?.spec?.name ?? '';

  function broadcastActivate(): void {
    if (stopped || !doc) return;
    safeCall(() => {
      doc.dispatchEvent?.(
        createA11yEvent(A11Y_SETTINGS_EVENT, {
          active: true,
          preferences: { ...prefs },
        }),
      );
    });
  }

  function applyPrefs(next: A11yPreferences): void {
    prefs = next;
    applyDocumentAccessibilityTokens(doc, prefs);
    safeCall(() => safeOpts.onApplyPreferences?.({ ...prefs }));
  }

  function onReady(): void {
    if (stopped) return;
    broadcastActivate();
  }

  function onChange(ev: Event): void {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (!isPlainRecord(detail)) return;
    applyPrefs(mergePreferencesPatch(prefs, detail));
  }

  function onStorage(ev: Event): void {
    if (stopped) return;
    const storageEvent = ev as Partial<StorageEvent> | undefined;
    if (
      storageEvent?.key !== null &&
      storageEvent?.key !== undefined &&
      storageEvent.key !== A11Y_SETTINGS_STORAGE_KEY
    ) {
      return;
    }
    const next =
      typeof storageEvent?.newValue === 'string'
        ? parsePreferencesRaw(storageEvent.newValue, win)
        : storageEvent?.key === null || storageEvent?.newValue === null
          ? parsePreferencesRaw(null, win)
          : resolveInitialPreferences(win, storage);
    if (preferencesEqual(prefs, next)) return;
    applyPrefs(next);
    broadcastActivate();
  }

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    const nextRing = next?.spec?.name;
    if (nextRing && nextRing !== lastRing) {
      lastRing = nextRing;
      broadcastActivate();
    }
  });

  safeCall(() => doc?.addEventListener?.(A11Y_SETTINGS_READY_EVENT, onReady));
  safeCall(() => doc?.addEventListener?.(A11Y_SETTINGS_CHANGE_EVENT, onChange));
  safeCall(() => win?.addEventListener?.('storage', onStorage));

  applyPrefs(prefs);
  broadcastActivate();

  return {
    getPreferences: () => ({ ...prefs }),
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(unsubRing);
      safeCall(() => doc?.removeEventListener?.(A11Y_SETTINGS_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener?.(A11Y_SETTINGS_CHANGE_EVENT, onChange));
      safeCall(() => win?.removeEventListener?.('storage', onStorage));
      safeCall(() => doc?.dispatchEvent?.(createA11yEvent(A11Y_SETTINGS_EVENT, { active: false })));
      safeCall(() => doc?.documentElement?.removeAttribute?.('data-aw-soften-flashes'));
      safeCall(() => doc?.documentElement?.removeAttribute?.('data-aw-reduced-motion'));
      safeCall(() => doc?.documentElement?.style?.removeProperty?.('--aw-caption-scale'));
    },
  };
}

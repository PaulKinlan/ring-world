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

const FORBIDDEN_PATCH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function getReducedMotionQuery(win: Window | undefined): MediaQueryList | null {
  if (typeof win?.matchMedia !== 'function') return null;
  try {
    return win.matchMedia('(prefers-reduced-motion: reduce)') ?? null;
  } catch {
    return null;
  }
}

function prefersReducedMotion(win: Window | undefined): boolean {
  return Boolean(getReducedMotionQuery(win)?.matches);
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);
}

function parsePreferencesRawWithOverride(
  raw: string | null | undefined,
  win: Window | undefined,
): { prefs: A11yPreferences; explicitReducedMotion: boolean } {
  const osReduced = prefersReducedMotion(win);
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isPlainRecord(parsed)) {
        const normalized = normalizeA11yPreferences(parsed);
        const explicitReducedMotion = typeof parsed.reducedMotion === 'boolean';
        if (!explicitReducedMotion && osReduced) {
          return { prefs: { ...normalized, reducedMotion: true }, explicitReducedMotion };
        }
        return { prefs: normalized, explicitReducedMotion };
      }
    } catch {
      // Malformed JSON falls back to defaults + OS reduced-motion preference.
    }
  }
  return {
    prefs: {
      ...DEFAULT_A11Y_PREFERENCES,
      reducedMotion: osReduced,
    },
    explicitReducedMotion: false,
  };
}

function resolveInitialPreferences(
  win: Window | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): { prefs: A11yPreferences; explicitReducedMotion: boolean } {
  let raw: string | null = null;
  if (storage && typeof storage.getItem === 'function') {
    try {
      raw = storage.getItem(A11Y_SETTINGS_STORAGE_KEY);
    } catch {
      raw = null;
    }
  }
  return parsePreferencesRawWithOverride(raw, win);
}

function mergePreferencesPatch(
  base: A11yPreferences,
  patch: Record<string, unknown>,
): A11yPreferences {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_PATCH_KEYS.has(key)) continue;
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

function applyDocumentAccessibilityTokens(doc: Document | undefined, prefs: A11yPreferences): void {
  const rootEl = doc?.documentElement;
  if (!rootEl) return;
  try {
    rootEl.style?.setProperty?.('--aw-caption-scale', String(prefs.captionScale));
    if (prefs.softenFlashes) {
      rootEl.setAttribute?.('data-aw-soften-flashes', 'true');
    } else {
      rootEl.removeAttribute?.('data-aw-soften-flashes');
    }
    if (prefs.reducedMotion) {
      rootEl.setAttribute?.('data-aw-reduced-motion', 'true');
    } else {
      rootEl.removeAttribute?.('data-aw-reduced-motion');
    }
  } catch {
    // Ignore detached or read-only root style/attribute environments.
  }
}

function clearDocumentAccessibilityTokens(doc: Document | undefined): void {
  const rootEl = doc?.documentElement;
  if (!rootEl) return;
  try {
    rootEl.removeAttribute?.('data-aw-soften-flashes');
    rootEl.removeAttribute?.('data-aw-reduced-motion');
    rootEl.style?.removeProperty?.('--aw-caption-scale');
  } catch {
    // Ignore detached or read-only root cleanup errors.
  }
}

export function attachA11ySettings(
  app: App,
  opts: AttachA11ySettingsOptions = {},
): A11ySettingsController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let storage: Pick<Storage, 'getItem'> | null | undefined = opts.storage;
  if (storage === undefined) {
    try {
      storage = win?.localStorage ?? null;
    } catch {
      storage = null;
    }
  }

  let stopped = false;
  const initial = resolveInitialPreferences(win, storage);
  let explicitReducedMotion = initial.explicitReducedMotion;
  let prefs = initial.prefs;
  let lastRing = app.spec?.name ?? '';

  function broadcastActivate(): void {
    if (stopped || !doc) return;
    doc.dispatchEvent?.(
      createA11yEvent(A11Y_SETTINGS_EVENT, {
        active: true,
        preferences: { ...prefs },
      }),
    );
  }

  function applyPrefs(next: A11yPreferences): void {
    prefs = next;
    applyDocumentAccessibilityTokens(doc, prefs);
    opts.onApplyPreferences?.({ ...prefs });
  }

  function onReady(): void {
    if (stopped) return;
    broadcastActivate();
  }

  function onChange(ev: Event): void {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (!isPlainRecord(detail)) return;
    if (typeof detail.reducedMotion === 'boolean') {
      explicitReducedMotion = true;
    }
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
    const resolved =
      typeof storageEvent?.newValue === 'string'
        ? parsePreferencesRawWithOverride(storageEvent.newValue, win)
        : storageEvent?.key === null || storageEvent?.newValue === null
          ? parsePreferencesRawWithOverride(null, win)
          : resolveInitialPreferences(win, storage);
    explicitReducedMotion = resolved.explicitReducedMotion;
    if (preferencesEqual(prefs, resolved.prefs)) return;
    applyPrefs(resolved.prefs);
    broadcastActivate();
  }

  const reducedMotionQuery = getReducedMotionQuery(win);
  function onMediaChange(ev: MediaQueryListEvent): void {
    if (stopped || explicitReducedMotion) return;
    const next = { ...prefs, reducedMotion: Boolean(ev.matches) };
    if (preferencesEqual(prefs, next)) return;
    applyPrefs(next);
    broadcastActivate();
  }
  reducedMotionQuery?.addEventListener?.('change', onMediaChange);

  const unsubRing = app.onRingChange?.((next) => {
    if (stopped) return;
    const nextRing = next?.spec?.name;
    if (nextRing && nextRing !== lastRing) {
      lastRing = nextRing;
      broadcastActivate();
    }
  });

  doc?.addEventListener?.(A11Y_SETTINGS_READY_EVENT, onReady);
  doc?.addEventListener?.(A11Y_SETTINGS_CHANGE_EVENT, onChange);
  win?.addEventListener?.('storage', onStorage);

  applyPrefs(prefs);
  broadcastActivate();

  return {
    getPreferences: () => ({ ...prefs }),
    stop() {
      if (stopped) return;
      stopped = true;
      for (const cleanup of [
        () => unsubRing?.(),
        () => doc?.removeEventListener?.(A11Y_SETTINGS_READY_EVENT, onReady),
        () => doc?.removeEventListener?.(A11Y_SETTINGS_CHANGE_EVENT, onChange),
        () => win?.removeEventListener?.('storage', onStorage),
        () => reducedMotionQuery?.removeEventListener?.('change', onMediaChange),
        () => doc?.dispatchEvent?.(createA11yEvent(A11Y_SETTINGS_EVENT, { active: false })),
        () => clearDocumentAccessibilityTokens(doc),
      ]) {
        try {
          cleanup();
        } catch {
          // Continue full teardown even if one listener or DOM hook throws.
        }
      }
    },
  };
}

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
import { applyKeyboardPreset } from './keyboard.ts';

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

/** Maximum serialized `arcward.a11y.v1` payload size accepted before `JSON.parse` (16 KiB). */
export const MAX_A11Y_PREFERENCES_BYTES = 16_384;

const FORBIDDEN_PATCH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;

function utf8ByteLength(text: string): number {
  return UTF8_ENCODER ? UTF8_ENCODER.encode(text).byteLength : text.length * 3;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizeOwnRecord(raw: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_PATCH_KEYS.has(key)) continue;
    clean[key] = value;
  }
  return clean;
}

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
  if (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= MAX_A11Y_PREFERENCES_BYTES &&
    utf8ByteLength(raw) <= MAX_A11Y_PREFERENCES_BYTES
  ) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isPlainRecord(parsed)) {
        const clean = sanitizeOwnRecord(parsed);
        const normalized = normalizeA11yPreferences(clean);
        const explicitReducedMotion = typeof own(clean, 'reducedMotion') === 'boolean';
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
    a.uiGain === b.uiGain &&
    Boolean(a.holdToToggleInput) === Boolean(b.holdToToggleInput) &&
    (a.surveyAimAssist ?? 'off') === (b.surveyAimAssist ?? 'off') &&
    (a.oneHandedPreset ?? 'standard') === (b.oneHandedPreset ?? 'standard')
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
  if (typeof prefs.captionScale === 'number' && Number.isFinite(prefs.captionScale)) {
    safeCall(() => rootEl.style?.setProperty?.('--aw-caption-scale', String(prefs.captionScale)));
  }
  if (typeof prefs.uiScale === 'number' && Number.isFinite(prefs.uiScale)) {
    safeCall(() => rootEl.style?.setProperty?.('--aw-ui-scale', String(prefs.uiScale)));
  }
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
  if (prefs.holdToToggleInput) {
    safeCall(() => rootEl.setAttribute?.('data-aw-hold-toggle', 'true'));
  } else {
    safeCall(() => rootEl.removeAttribute?.('data-aw-hold-toggle'));
  }
  if (prefs.surveyAimAssist && prefs.surveyAimAssist !== 'off') {
    safeCall(() => rootEl.setAttribute?.('data-aw-survey-assist', prefs.surveyAimAssist ?? 'off'));
  } else {
    safeCall(() => rootEl.removeAttribute?.('data-aw-survey-assist'));
  }
  if (prefs.oneHandedPreset && prefs.oneHandedPreset !== 'standard') {
    safeCall(() =>
      rootEl.setAttribute?.('data-aw-one-handed', prefs.oneHandedPreset ?? 'standard'),
    );
  } else {
    safeCall(() => rootEl.removeAttribute?.('data-aw-one-handed'));
  }
}

function clearDocumentAccessibilityTokens(doc: Document | undefined): void {
  const rootEl = doc?.documentElement;
  if (!rootEl) return;
  safeCall(() => rootEl.removeAttribute?.('data-aw-soften-flashes'));
  safeCall(() => rootEl.removeAttribute?.('data-aw-reduced-motion'));
  safeCall(() => rootEl.removeAttribute?.('data-aw-hold-toggle'));
  safeCall(() => rootEl.removeAttribute?.('data-aw-survey-assist'));
  safeCall(() => rootEl.removeAttribute?.('data-aw-one-handed'));
  safeCall(() => rootEl.style?.removeProperty?.('--aw-caption-scale'));
  safeCall(() => rootEl.style?.removeProperty?.('--aw-ui-scale'));
}

export function attachA11ySettings(
  app: App,
  opts: AttachA11ySettingsOptions = {},
): A11ySettingsController {
  const safeOpts: AttachA11ySettingsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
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
  const initial = resolveInitialPreferences(win, storage);
  let explicitReducedMotion = initial.explicitReducedMotion;
  let prefs = initial.prefs;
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
    if (doc) applyKeyboardPreset(doc, prefs.oneHandedPreset);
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
    if (typeof own(detail, 'reducedMotion') === 'boolean') {
      explicitReducedMotion = true;
    }
    applyPrefs(mergePreferencesPatch(prefs, detail));
  }

  function onStorage(ev: Event): void {
    if (stopped || !ev) return;
    let storageArea: Storage | null | undefined;
    let key: string | null | undefined;
    let newValue: string | null | undefined;
    try {
      const storageEvent = ev as Partial<StorageEvent>;
      storageArea = storageEvent.storageArea;
      key = storageEvent.key;
      newValue = storageEvent.newValue;
    } catch {
      return;
    }
    if (storageArea && storage && storageArea !== storage) {
      return;
    }
    if (key !== null && key !== undefined && key !== A11Y_SETTINGS_STORAGE_KEY) {
      return;
    }
    const resolved =
      typeof newValue === 'string'
        ? parsePreferencesRawWithOverride(newValue, win)
        : key === null || newValue === null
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
    const next = { ...prefs, reducedMotion: Boolean(ev?.matches) };
    if (preferencesEqual(prefs, next)) return;
    applyPrefs(next);
    broadcastActivate();
  }
  safeCall(() => reducedMotionQuery?.addEventListener?.('change', onMediaChange));

  let unsubRing: (() => void) | undefined;
  safeCall(() => {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped) return;
      const nextRing = next?.spec?.name;
      if (nextRing && nextRing !== lastRing) {
        lastRing = nextRing;
        broadcastActivate();
      }
    });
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
      safeCall(() => reducedMotionQuery?.removeEventListener?.('change', onMediaChange));
      safeCall(() => doc?.dispatchEvent?.(createA11yEvent(A11Y_SETTINGS_EVENT, { active: false })));
      clearDocumentAccessibilityTokens(doc);
      if (doc) applyKeyboardPreset(doc);
    },
  };
}

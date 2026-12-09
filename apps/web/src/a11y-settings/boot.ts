// Runtime controller for `?flags=a11y-settings` (`docs/tasks/web-a11y-settings-flag.md`, #1364):
// hydrates persisted accessibility preferences (`arcward.a11y.v1`), seeds `reducedMotion` from
// OS `(prefers-reduced-motion: reduce)` when unset, relays `A11Y_SETTINGS_EVENT`, applies
// live root tokens (`data-aw-reduced-motion`, `data-aw-soften-flashes`, `--aw-caption-scale`),
// and tears down cleanly on `stop()`.
import type { App } from '../app.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  A11Y_SETTINGS_READY_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  type A11yPreferences,
  DEFAULT_A11Y_PREFERENCES,
} from './mirror.ts';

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

function resolveInitialPreferences(
  win: Window | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): A11yPreferences {
  try {
    const raw = storage?.getItem(A11Y_SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<A11yPreferences>;
      return { ...DEFAULT_A11Y_PREFERENCES, ...parsed };
    }
  } catch {
    // Ignore storage read failures or corrupt JSON.
  }
  const prefersReduced =
    typeof win?.matchMedia === 'function' &&
    win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return {
    ...DEFAULT_A11Y_PREFERENCES,
    reducedMotion: Boolean(prefersReduced),
  };
}

function applyDocumentAccessibilityTokens(doc: Document | undefined, prefs: A11yPreferences): void {
  const rootEl = doc?.documentElement;
  if (!rootEl) return;
  rootEl.style.setProperty('--aw-caption-scale', String(prefs.captionScale));
  if (prefs.softenFlashes) {
    rootEl.setAttribute('data-aw-soften-flashes', 'true');
  } else {
    rootEl.removeAttribute('data-aw-soften-flashes');
  }
  if (prefs.reducedMotion) {
    rootEl.setAttribute('data-aw-reduced-motion', 'true');
  } else {
    rootEl.removeAttribute('data-aw-reduced-motion');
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
  let prefs = resolveInitialPreferences(win, storage);
  let lastRing = app.spec?.name ?? '';

  function broadcastActivate(): void {
    if (stopped || !doc) return;
    doc.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_EVENT, {
        detail: {
          active: true,
          preferences: prefs,
        },
      }),
    );
  }

  function applyPrefs(next: A11yPreferences): void {
    prefs = next;
    applyDocumentAccessibilityTokens(doc, prefs);
    opts.onApplyPreferences?.(prefs);
  }

  function onReady(): void {
    broadcastActivate();
  }

  function onChange(ev: Event): void {
    if (stopped) return;
    const detail = (ev as CustomEvent<A11yPreferences> | undefined)?.detail;
    if (!detail || typeof detail !== 'object') return;
    applyPrefs({ ...DEFAULT_A11Y_PREFERENCES, ...detail });
  }

  const unsubRing = app.onRingChange?.((next) => {
    if (stopped) return;
    if (next.spec.name !== lastRing) {
      lastRing = next.spec.name;
      broadcastActivate();
    }
  });

  doc?.addEventListener(A11Y_SETTINGS_READY_EVENT, onReady);
  doc?.addEventListener(A11Y_SETTINGS_CHANGE_EVENT, onChange);

  applyPrefs(prefs);
  broadcastActivate();

  return {
    getPreferences: () => prefs,
    stop() {
      if (stopped) return;
      stopped = true;
      unsubRing?.();
      doc?.removeEventListener(A11Y_SETTINGS_READY_EVENT, onReady);
      doc?.removeEventListener(A11Y_SETTINGS_CHANGE_EVENT, onChange);
      doc?.dispatchEvent(
        new CustomEvent(A11Y_SETTINGS_EVENT, {
          detail: { active: false },
        }),
      );
      doc?.documentElement?.removeAttribute('data-aw-soften-flashes');
      doc?.documentElement?.removeAttribute('data-aw-reduced-motion');
      doc?.documentElement?.style?.removeProperty('--aw-caption-scale');
    },
  };
}

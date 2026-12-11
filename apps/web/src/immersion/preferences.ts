// Shared option & accessibility preference helpers for Desktop/Gamepad Immersion (#4800).
// Pure, zero heavy workspace imports, SSR/private-browsing safe, prototype-pollution hardened.

export const KEYBOARD_LOCK_FLAG = 'keyboard-lock';
export const GAMEPAD_HAPTICS_FLAG = 'gamepad-haptics';

/** Matches `OPTIONS_OPEN_EVENT` in `@arcward/ui` (`packages/ui/src/panels/options/types.ts`). */
export const IMMERSION_OPTIONS_OPEN_EVENT = 'arcward:options-open';

/** CustomEvent dispatched on `document` when haptic feedback toggle state updates live. */
export const GAMEPAD_HAPTICS_STATE_EVENT = 'arcward:gamepad-haptics';

const OPTIONS_STORAGE_KEY = 'arcward.options.v1';
const A11Y_STORAGE_KEY = 'arcward.a11y.v1';
const A11Y_SETTINGS_EVENT = 'arcward:a11y-settings';
const A11Y_SETTINGS_CHANGE_EVENT = 'arcward:a11y-settings-change';
const OPTIONS_CHANGE_EVENT = 'arcward:options-change';
const REDUCED_MOTION_ATTR = 'data-aw-reduced-motion';
const REDUCED_MOTION_MEDIA = '(prefers-reduced-motion: reduce)';
const MAX_STORAGE_BYTES = 16_384;

export interface HapticsPreferenceState {
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
  readonly optionDisabled: boolean;
}

export interface HapticsPreferenceEnv {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: Pick<Storage, 'getItem'> | null;
}

export interface HapticsPreferenceSubscription {
  get(): HapticsPreferenceState;
  isEnabled(): boolean;
  stop(): void;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);
}

function parseBoundedJson(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_STORAGE_BYTES) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function resolveStorage(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  win: Window | null | undefined,
): Pick<Storage, 'getItem'> | null {
  if (storage !== undefined) return storage;
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

function safeReadStorage(storage: Pick<Storage, 'getItem'> | null, key: string): string | null {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function readReducedMotionMedia(win: Window | null | undefined): MediaQueryList | null {
  if (typeof win?.matchMedia !== 'function') return null;
  try {
    return win.matchMedia(REDUCED_MOTION_MEDIA) ?? null;
  } catch {
    return null;
  }
}

function extractOptionsSnapshot(raw: Record<string, unknown> | null): {
  optionDisabled?: boolean;
  reducedMotion?: boolean;
} {
  if (!raw) return {};
  const explicit = own(raw, 'gamepadHaptics');
  const rawOverrides = own(raw, 'flagOverrides');
  const overrideFlag = isPlainRecord(rawOverrides)
    ? own(rawOverrides, GAMEPAD_HAPTICS_FLAG)
    : undefined;
  const rm = own(raw, 'reducedMotion');
  return {
    ...(explicit === false || overrideFlag === false
      ? { optionDisabled: true }
      : explicit === true || overrideFlag === true
        ? { optionDisabled: false }
        : {}),
    ...(typeof rm === 'boolean' ? { reducedMotion: rm } : {}),
  };
}

function extractA11yReducedMotion(raw: Record<string, unknown> | null): boolean | undefined {
  if (!raw) return undefined;
  const rm = own(raw, 'reducedMotion');
  if (typeof rm === 'boolean') return rm;
  const nested = own(raw, 'preferences');
  if (isPlainRecord(nested)) {
    const nestedRm = own(nested, 'reducedMotion');
    if (typeof nestedRm === 'boolean') return nestedRm;
  }
  return undefined;
}

/** Reads combined Reduced Motion & Gamepad Haptics suppression state safely from DOM/OS/storage. */
export function readHapticsPreferenceState(env: HapticsPreferenceEnv = {}): HapticsPreferenceState {
  const doc = env.doc === undefined ? (typeof document !== 'undefined' ? document : null) : env.doc;
  const win = env.win === undefined ? (typeof window !== 'undefined' ? window : null) : env.win;
  const storage = resolveStorage(env.storage, win);

  const a11yJson = parseBoundedJson(safeReadStorage(storage, A11Y_STORAGE_KEY));
  const optionsJson = parseBoundedJson(safeReadStorage(storage, OPTIONS_STORAGE_KEY));
  const optsSnap = extractOptionsSnapshot(optionsJson);
  const a11yRm = extractA11yReducedMotion(a11yJson);
  const osRm = Boolean(readReducedMotionMedia(win)?.matches);
  const attrRm = doc?.documentElement?.getAttribute?.(REDUCED_MOTION_ATTR) === 'true';

  const reducedMotion = Boolean(
    attrRm ||
      optsSnap.reducedMotion === true ||
      a11yRm === true ||
      (a11yRm === undefined && optsSnap.reducedMotion !== false && osRm),
  );
  const optionDisabled = optsSnap.optionDisabled === true;
  return {
    reducedMotion,
    optionDisabled,
    enabled: !reducedMotion && !optionDisabled,
  };
}

/** Subscribes to OS reduced-motion, `arcward.a11y.v1`, `arcward.options.v1`, and live toggle events. */
export function subscribeHapticsPreference(
  onChange: (next: HapticsPreferenceState) => void,
  env: HapticsPreferenceEnv = {},
): HapticsPreferenceSubscription {
  const doc = env.doc === undefined ? (typeof document !== 'undefined' ? document : null) : env.doc;
  const win = env.win === undefined ? (typeof window !== 'undefined' ? window : null) : env.win;
  const storage = resolveStorage(env.storage, win);

  let liveOptionDisabled: boolean | undefined;
  let liveReducedMotion: boolean | undefined;
  let stopped = false;

  const compute = (): HapticsPreferenceState => {
    const base = readHapticsPreferenceState({ doc, win, storage });
    const reducedMotion = liveReducedMotion !== undefined ? liveReducedMotion : base.reducedMotion;
    const optionDisabled =
      liveOptionDisabled !== undefined ? liveOptionDisabled : base.optionDisabled;
    return {
      reducedMotion,
      optionDisabled,
      enabled: !reducedMotion && !optionDisabled,
    };
  };

  let current = compute();

  const notifyIfChanged = (): void => {
    if (stopped) return;
    const next = compute();
    if (
      next.enabled === current.enabled &&
      next.reducedMotion === current.reducedMotion &&
      next.optionDisabled === current.optionDisabled
    ) {
      return;
    }
    current = next;
    try {
      onChange(next);
    } catch {
      // Isolate preference observer exceptions from input/audio listeners.
    }
  };

  const onA11yEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (isPlainRecord(detail)) {
      const rm = extractA11yReducedMotion(detail);
      if (typeof rm === 'boolean') liveReducedMotion = rm;
    }
    notifyIfChanged();
  };

  const onOptionsEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (isPlainRecord(detail)) {
      const snap = extractOptionsSnapshot(detail);
      if (typeof snap.optionDisabled === 'boolean') {
        liveOptionDisabled = snap.optionDisabled;
      }
      if (typeof snap.reducedMotion === 'boolean') {
        liveReducedMotion = snap.reducedMotion;
      }
    }
    notifyIfChanged();
  };

  const onHapticsEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (!isPlainRecord(detail)) return;
    const enabled = own(detail, 'enabled');
    if (typeof enabled === 'boolean') {
      liveOptionDisabled = !enabled;
      notifyIfChanged();
    }
  };

  const onStorage = (ev: Event): void => {
    if (stopped || !ev) return;
    try {
      const se = ev as Partial<StorageEvent>;
      if (se.storageArea && storage && se.storageArea !== storage) return;
      if (
        se.key !== null &&
        se.key !== undefined &&
        se.key !== A11Y_STORAGE_KEY &&
        se.key !== OPTIONS_STORAGE_KEY
      ) {
        return;
      }
    } catch {
      return;
    }
    liveOptionDisabled = undefined;
    liveReducedMotion = undefined;
    notifyIfChanged();
  };

  const mql = readReducedMotionMedia(win);
  const onMediaChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    liveReducedMotion = Boolean(ev?.matches);
    notifyIfChanged();
  };

  const removers: Array<() => void> = [];
  const listen = (
    target:
      | {
          addEventListener?: (type: string, fn: EventListener) => void;
          removeEventListener?: (type: string, fn: EventListener) => void;
        }
      | null
      | undefined,
    type: string,
    fn: EventListener,
  ): void => {
    if (!target || typeof target.addEventListener !== 'function') return;
    try {
      target.addEventListener(type, fn);
      removers.push(() => {
        try {
          target.removeEventListener?.(type, fn);
        } catch {
          // Ignore teardown errors on mocked targets.
        }
      });
    } catch {
      // Ignore listener errors on minimal host stubs.
    }
  };

  listen(doc, A11Y_SETTINGS_EVENT, onA11yEvent);
  listen(doc, A11Y_SETTINGS_CHANGE_EVENT, onA11yEvent);
  listen(doc, OPTIONS_CHANGE_EVENT, onOptionsEvent);
  listen(doc, GAMEPAD_HAPTICS_STATE_EVENT, onHapticsEvent);
  listen(win, 'storage', onStorage);
  if (mql && typeof mql.addEventListener === 'function') {
    try {
      mql.addEventListener('change', onMediaChange);
      removers.push(() => {
        try {
          mql.removeEventListener?.('change', onMediaChange);
        } catch {
          // Ignore MQL teardown errors.
        }
      });
    } catch {
      // Ignore MQL attach errors.
    }
  }

  return {
    get(): HapticsPreferenceState {
      return current;
    },
    isEnabled(): boolean {
      current = compute();
      return current.enabled;
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const off of removers.splice(0).reverse()) {
        off();
      }
    },
  };
}

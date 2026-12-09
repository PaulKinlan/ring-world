import {
  DEFAULT_PRESENCE_VISIBILITY,
  isValidPresenceDistanceFilter,
  isValidPresenceVisibility,
  type PresenceDistanceFilter,
  type PresenceVisibility,
} from '@arcward/sim';

export const PRESENCE_PREFS_STORAGE_KEY = 'arcward:sky-arch-beacons:v1';

export interface PresencePrefs {
  readonly visibility: PresenceVisibility;
  readonly filter: PresenceDistanceFilter;
  readonly overlayVisible: boolean;
}

export const DEFAULT_PRESENCE_PREFS: Readonly<PresencePrefs> = Object.freeze({
  visibility: DEFAULT_PRESENCE_VISIBILITY,
  filter: 'all',
  overlayVisible: true,
});

export interface PresencePrefStore {
  load(): PresencePrefs;
  save(prefs: PresencePrefs): void;
}

export interface PresencePrefStoreOptions {
  /** Override `localStorage` (`null` simulates private/blocked storage). */
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly key?: string;
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Safe non-throwing local preference store for `?flags=sky-arch-beacons` (`32-telemetry-privacy.md`).
 * Always falls back to `'stealth'` visibility if storage is blocked, throws `SecurityError` /
 * `QuotaExceededError`, or contains corrupt/tampered JSON.
 */
export function createPresencePrefStore(opts: PresencePrefStoreOptions = {}): PresencePrefStore {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const storage = safeOpts.storage === undefined ? defaultStorage() : safeOpts.storage;
  const key =
    typeof safeOpts.key === 'string' && safeOpts.key.length > 0
      ? safeOpts.key
      : PRESENCE_PREFS_STORAGE_KEY;
  let memory: PresencePrefs = { ...DEFAULT_PRESENCE_PREFS };

  return {
    load(): PresencePrefs {
      if (!storage) return { ...memory };
      let raw: string | null = null;
      try {
        raw = storage.getItem(key);
      } catch {
        return { ...memory };
      }
      if (!raw) return { ...memory };
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown> | null;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return { ...DEFAULT_PRESENCE_PREFS };
        }
        const visibility = isValidPresenceVisibility(parsed.visibility)
          ? parsed.visibility
          : DEFAULT_PRESENCE_VISIBILITY;
        const filter = isValidPresenceDistanceFilter(parsed.filter) ? parsed.filter : 'all';
        const overlayVisible =
          typeof parsed.overlayVisible === 'boolean' ? parsed.overlayVisible : true;
        memory = { visibility, filter, overlayVisible };
        return { ...memory };
      } catch {
        return { ...DEFAULT_PRESENCE_PREFS };
      }
    },

    save(prefs: PresencePrefs): void {
      const safePrefs =
        prefs && typeof prefs === 'object' && !Array.isArray(prefs)
          ? prefs
          : DEFAULT_PRESENCE_PREFS;
      const sanitized: PresencePrefs = {
        visibility: isValidPresenceVisibility(safePrefs.visibility)
          ? safePrefs.visibility
          : DEFAULT_PRESENCE_VISIBILITY,
        filter: isValidPresenceDistanceFilter(safePrefs.filter) ? safePrefs.filter : 'all',
        overlayVisible:
          typeof safePrefs.overlayVisible === 'boolean' ? safePrefs.overlayVisible : true,
      };
      memory = sanitized;
      if (!storage) return;
      try {
        storage.setItem(key, JSON.stringify(sanitized));
      } catch {
        // QuotaExceededError / SecurityError in private mode: keep in-memory state cleanly.
      }
    },
  };
}

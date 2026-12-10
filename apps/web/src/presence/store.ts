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

const MAX_PREFS_BYTES = 4_096;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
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
  const safeOpts: Record<string, unknown> =
    opts && typeof opts === 'object' && !Array.isArray(opts)
      ? (opts as unknown as Record<string, unknown>)
      : {};
  const rawStorage = own(safeOpts, 'storage') as
    | Pick<Storage, 'getItem' | 'setItem'>
    | null
    | undefined;
  const storage = rawStorage === undefined ? defaultStorage() : rawStorage;
  const rawKey = own(safeOpts, 'key');
  const key = typeof rawKey === 'string' && rawKey.length > 0 ? rawKey : PRESENCE_PREFS_STORAGE_KEY;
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
      if (typeof raw !== 'string' || !raw || raw.length > MAX_PREFS_BYTES) {
        return { ...DEFAULT_PRESENCE_PREFS };
      }
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown> | null;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return { ...DEFAULT_PRESENCE_PREFS };
        }
        const rawVisibility = own(parsed, 'visibility');
        const rawFilter = own(parsed, 'filter');
        const rawOverlay = own(parsed, 'overlayVisible');
        const visibility = isValidPresenceVisibility(rawVisibility)
          ? rawVisibility
          : DEFAULT_PRESENCE_VISIBILITY;
        const filter = isValidPresenceDistanceFilter(rawFilter) ? rawFilter : 'all';
        const overlayVisible = typeof rawOverlay === 'boolean' ? rawOverlay : true;
        memory = { visibility, filter, overlayVisible };
        return { ...memory };
      } catch {
        return { ...DEFAULT_PRESENCE_PREFS };
      }
    },

    save(prefs: PresencePrefs): void {
      const safePrefs =
        prefs && typeof prefs === 'object' && !Array.isArray(prefs)
          ? (prefs as unknown as Record<string, unknown>)
          : null;
      const rawVisibility = safePrefs ? own(safePrefs, 'visibility') : undefined;
      const rawFilter = safePrefs ? own(safePrefs, 'filter') : undefined;
      const rawOverlay = safePrefs ? own(safePrefs, 'overlayVisible') : undefined;
      const sanitized: PresencePrefs = {
        visibility: isValidPresenceVisibility(rawVisibility)
          ? rawVisibility
          : DEFAULT_PRESENCE_VISIBILITY,
        filter: isValidPresenceDistanceFilter(rawFilter) ? rawFilter : 'all',
        overlayVisible: typeof rawOverlay === 'boolean' ? rawOverlay : true,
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

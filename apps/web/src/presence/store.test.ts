import { describe, expect, it } from 'vitest';
import {
  createPresencePrefStore,
  DEFAULT_PRESENCE_PREFS,
  PRESENCE_PREFS_STORAGE_KEY,
} from './store.ts';

function makeMemoryStorage(): {
  data: Map<string, string>;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
} {
  const data = new Map<string, string>();
  return {
    data,
    storage: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => {
        data.set(k, v);
      },
    },
  };
}

describe('apps/web/presence/store', () => {
  it('defaults to stealth visibility and round-trips valid preferences', () => {
    const mem = makeMemoryStorage();
    const store = createPresencePrefStore({ storage: mem.storage });
    expect(store.load()).toEqual(DEFAULT_PRESENCE_PREFS);
    expect(store.load().visibility).toBe('stealth');

    store.save({ visibility: 'friends', filter: 'arch', overlayVisible: false });
    const store2 = createPresencePrefStore({ storage: mem.storage });
    expect(store2.load()).toEqual({
      visibility: 'friends',
      filter: 'arch',
      overlayVisible: false,
    });
  });

  it('recovers cleanly from corrupt JSON, invalid enum fields, and SecurityError/QuotaExceededError', () => {
    const mem = makeMemoryStorage();
    mem.data.set(PRESENCE_PREFS_STORAGE_KEY, '{corrupt');
    const store1 = createPresencePrefStore({ storage: mem.storage });
    expect(store1.load()).toEqual(DEFAULT_PRESENCE_PREFS);

    mem.data.set(
      PRESENCE_PREFS_STORAGE_KEY,
      JSON.stringify({ visibility: 'hacked', filter: 'unknown', overlayVisible: 'yes' }),
    );
    expect(store1.load()).toEqual(DEFAULT_PRESENCE_PREFS);

    // Throwing storage (private browsing / quota exceeded) never throws and falls back safely
    const throwingStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    const store2 = createPresencePrefStore({ storage: throwingStorage });
    expect(store2.load()).toEqual(DEFAULT_PRESENCE_PREFS);
    expect(() =>
      store2.save({ visibility: 'public', filter: 'regional', overlayVisible: true }),
    ).not.toThrow();
    expect(store2.load()).toEqual({
      visibility: 'public',
      filter: 'regional',
      overlayVisible: true,
    });

    // Array JSON payload & nullish opts/prefs fall back cleanly to defaults
    mem.data.set(PRESENCE_PREFS_STORAGE_KEY, '[]');
    expect(store1.load()).toEqual(DEFAULT_PRESENCE_PREFS);
    const nullOptsStore = createPresencePrefStore(null as unknown as Record<string, never>);
    expect(() =>
      nullOptsStore.save(null as unknown as typeof DEFAULT_PRESENCE_PREFS),
    ).not.toThrow();
    expect(nullOptsStore.load()).toEqual(DEFAULT_PRESENCE_PREFS);
    expect(() =>
      store1.save(['public', 'local'] as unknown as typeof DEFAULT_PRESENCE_PREFS),
    ).not.toThrow();
    expect(store1.load()).toEqual(DEFAULT_PRESENCE_PREFS);

    // Oversized storage payload (>4 KB) and prototype-inherited prefs fall back to defaults safely.
    mem.data.set(
      PRESENCE_PREFS_STORAGE_KEY,
      JSON.stringify({ visibility: 'public', pad: 'x'.repeat(5_000) }),
    );
    expect(store1.load()).toEqual(DEFAULT_PRESENCE_PREFS);
    const inheritedPrefs = Object.create({
      visibility: 'public',
      filter: 'arch',
      overlayVisible: false,
    });
    store1.save(inheritedPrefs);
    expect(store1.load()).toEqual(DEFAULT_PRESENCE_PREFS);

    // Array opts and non-string storage.getItem return fall back cleanly to defaults.
    const nonStringStore = createPresencePrefStore({
      storage: {
        getItem: () => 42 as unknown as string,
        setItem: () => {},
      },
    });
    expect(nonStringStore.load()).toEqual(DEFAULT_PRESENCE_PREFS);
    const arrayOptsStore = createPresencePrefStore([] as unknown as Record<string, never>);
    expect(arrayOptsStore.load()).toEqual(DEFAULT_PRESENCE_PREFS);
  });
});

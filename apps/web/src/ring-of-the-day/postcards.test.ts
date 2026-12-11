// Daily ring postcard persistence, bounding, URL/ring matching, and save-registry/world-file
// compatibility tests (#4978). Runs in Node with zero DOM/GPU needed.

import { dayOf, ringOfTheDay } from '@arcward/address';
import { describe, expect, it } from 'vitest';
import { createGameSaveRegistry, type SaveRecord } from '../save-registry/index.ts';
import { decodeValue, encodeValue } from '../world-file/format/value-codec.ts';
import {
  appendDayThumbnail,
  createDayPostcardsStore,
  DAY_POSTCARDS_DB_NAME,
  DAY_POSTCARDS_STORE_NAME,
  type DayPostcardsRecord,
  type DayPostcardThumbnail,
  extractRingFromPostcardUrl,
  fitThumbSize,
  MAX_DAY_POSTCARDS_BYTES,
  MAX_POSTCARDS_PER_DAY,
  MAX_THUMB_BYTES,
  resolvePostcardCaptureDay,
  sanitizeDayRecord,
  sanitizePostcardUrl,
  sanitizeThumbMime,
} from './postcards.ts';

function createMockIdb(): {
  idb: IDBFactory;
  rows: Map<string, unknown>;
  getAllCount: () => number;
} {
  const rows = new Map<string, unknown>();
  let getAllCount = 0;

  const idb = {
    open() {
      const req = {
        result: undefined as unknown,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };
      const storeNames = new Set<string>();
      const db = {
        objectStoreNames: {
          contains: (name: string) => storeNames.has(name),
        },
        createObjectStore(name: string) {
          storeNames.add(name);
          return {};
        },
        onversionchange: null as (() => void) | null,
        onclose: null as (() => void) | null,
        close() {},
        transaction() {
          const ops: Array<() => void> = [];
          const tx = {
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore() {
              return {
                get(key: string) {
                  const r = {
                    result: rows.get(key),
                    onsuccess: null as (() => void) | null,
                    onerror: null as (() => void) | null,
                  };
                  ops.push(() => r.onsuccess?.());
                  return r;
                },
                put(value: { date: string }) {
                  rows.set(value.date, structuredClone(value));
                  return {};
                },
                getAll() {
                  getAllCount += 1;
                  const r = {
                    result: [...rows.values()].map((v) => structuredClone(v)),
                    onsuccess: null as (() => void) | null,
                    onerror: null as (() => void) | null,
                  };
                  ops.push(() => r.onsuccess?.());
                  return r;
                },
              };
            },
          };
          queueMicrotask(() => {
            while (ops.length > 0) ops.shift()?.();
            queueMicrotask(() => tx.oncomplete?.());
          });
          return tx;
        },
      };
      req.result = db;
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  } as unknown as IDBFactory;

  return { idb, rows, getAllCount: () => getAllCount };
}

function makeThumb(byteLen: number, suffix: string, savedAtMs = 1000): DayPostcardThumbnail {
  return {
    mime: 'image/webp',
    bytes: new Uint8Array(byteLen).fill(suffix.charCodeAt(0) & 0xff),
    width: 240,
    height: 135,
    url: `/r/lokon-fintis?view=${suffix}`,
    savedAtMs,
  };
}

describe('thumbnail fitting and sanitizing', () => {
  it('scales large captures into 240x150 preserving aspect ratio', () => {
    expect(fitThumbSize(1920, 1080)).toEqual({ width: 240, height: 135 });
    expect(fitThumbSize(1000, 1000)).toEqual({ width: 150, height: 150 });
    expect(fitThumbSize(600, 1200)).toEqual({ width: 75, height: 150 });
    expect(fitThumbSize(120, 80)).toEqual({ width: 120, height: 80 });
    expect(fitThumbSize(0, Number.NaN)).toEqual({ width: 1, height: 1 });
  });

  it('allows only raster image MIMEs and safe arcward/http(s) URLs', () => {
    expect(sanitizeThumbMime('image/webp')).toBe('image/webp');
    expect(sanitizeThumbMime('image/jpeg; charset=binary')).toBe('image/jpeg');
    expect(sanitizeThumbMime('image/png')).toBe('image/png');
    expect(sanitizeThumbMime('image/svg+xml')).toBeNull();
    expect(sanitizeThumbMime('text/html')).toBeNull();

    expect(sanitizePostcardUrl('https://arcward.app/r/lokon-fintis?class=orbital#look=1,2')).toBe(
      '/r/lokon-fintis?class=orbital#look=1,2',
    );
    expect(sanitizePostcardUrl('javascript:alert(1)')).toBe('');
    expect(sanitizePostcardUrl('data:text/html,<script>')).toBe('');
    expect(sanitizePostcardUrl('//evil.example/foo')).toBe('');
    expect(sanitizePostcardUrl('/r/lokon-fintis\nfoo')).toBe('');
    expect(extractRingFromPostcardUrl('https://arcward.app/r/lokon-fintis/basne-gen?t=0.5')).toBe(
      'lokon-fintis',
    );
  });

  it('bounds postcards per day by count and total byte size', () => {
    let list: DayPostcardThumbnail[] = [];
    for (let i = 1; i <= 6; i++) {
      list = appendDayThumbnail(list, makeThumb(32, String(i), i * 100));
    }
    expect(list).toHaveLength(MAX_POSTCARDS_PER_DAY);
    expect(list.map((t) => t.url)).toEqual([
      '/r/lokon-fintis?view=3',
      '/r/lokon-fintis?view=4',
      '/r/lokon-fintis?view=5',
      '/r/lokon-fintis?view=6',
    ]);

    // Four 90 KiB thumbnails (360 KiB) must drop oldest down to <= 256 KiB.
    let heavy: DayPostcardThumbnail[] = [];
    for (let i = 1; i <= 4; i++) {
      heavy = appendDayThumbnail(heavy, makeThumb(90 * 1024, String(i), i * 100));
    }
    expect(heavy).toHaveLength(2);
    expect(heavy.reduce((sum, t) => sum + t.bytes.byteLength, 0)).toBeLessThanOrEqual(
      MAX_DAY_POSTCARDS_BYTES,
    );
    expect(heavy.map((t) => t.url)).toEqual(['/r/lokon-fintis?view=3', '/r/lokon-fintis?view=4']);
  });

  it('drops corrupt, oversized, or XSS-tainted records on read', () => {
    expect(sanitizeDayRecord(null)).toBeNull();
    expect(sanitizeDayRecord({ date: 'not-a-date', thumbnails: [] })).toBeNull();
    expect(
      sanitizeDayRecord({
        date: '2026-12-11',
        thumbnails: [
          {
            mime: 'image/svg+xml',
            bytes: new Uint8Array([1, 2, 3]),
            width: 100,
            height: 60,
            url: '/r/lokon-fintis',
            savedAtMs: 1,
          },
          {
            mime: 'image/png',
            bytes: new Uint8Array(MAX_THUMB_BYTES + 1),
            width: 100,
            height: 60,
            url: '/r/lokon-fintis',
            savedAtMs: 2,
          },
          {
            mime: 'image/png',
            bytes: new Uint8Array([1, 2, 3, 4]),
            width: 120,
            height: 80,
            url: 'javascript:alert(1)',
            savedAtMs: 3,
          },
        ],
      }),
    ).toEqual({
      date: '2026-12-11',
      thumbnails: [
        {
          mime: 'image/png',
          bytes: new Uint8Array([1, 2, 3, 4]),
          width: 120,
          height: 80,
          url: '',
          savedAtMs: 3,
        },
      ],
    });
  });
});

describe('resolving which day owns a captured postcard', () => {
  const DEC_11 = Date.parse('2026-12-11T12:00:00Z');
  const DEC_14 = Date.parse('2026-12-14T12:00:00Z');
  const DEC_12_JUST_AFTER_MIDNIGHT = Date.parse('2026-12-12T00:00:05Z');

  it('matches today ring, past #day= markers across midnight, and rejects mismatched rings', () => {
    const dec11Ring = ringOfTheDay('2026-12-11').ring;
    const dec14Ring = ringOfTheDay('2026-12-14').ring;

    expect(
      resolvePostcardCaptureDay({
        nowMs: DEC_14,
        hash: '',
        ringName: dec14Ring,
        captureUrl: `https://arcward.app/r/${dec14Ring}/basne-gen`,
      }),
    ).toBe('2026-12-14');

    expect(
      resolvePostcardCaptureDay({
        nowMs: DEC_14,
        hash: '#day=2026-12-11',
        ringName: dec11Ring,
        captureUrl: `https://arcward.app/r/${dec11Ring}`,
      }),
    ).toBe('2026-12-11');

    // Opened on Dec 11 via /day/today (#day=2026-12-11), captured after 00:00 UTC on Dec 12:
    expect(
      resolvePostcardCaptureDay({
        nowMs: DEC_12_JUST_AFTER_MIDNIGHT,
        hash: `#day=${dayOf(DEC_11)}`,
        ringName: dec11Ring,
        captureUrl: `https://arcward.app/r/${dec11Ring}`,
      }),
    ).toBe('2026-12-11');

    // Non-daily ring or late capture URL from another ring must not attach to today.
    expect(
      resolvePostcardCaptureDay({
        nowMs: DEC_14,
        hash: '#day=2026-12-11',
        ringName: 'amber-hollow',
        captureUrl: 'https://arcward.app/r/amber-hollow',
      }),
    ).toBeUndefined();

    expect(
      resolvePostcardCaptureDay({
        nowMs: DEC_14,
        hash: '',
        ringName: dec14Ring,
        captureUrl: 'https://arcward.app/r/amber-hollow',
      }),
    ).toBeUndefined();
  });
});

describe('DayPostcardsStore persistence and world-file compatibility', () => {
  it('serializes concurrent saves for the same day without lost thumbnails or cap breaches', async () => {
    const mock = createMockIdb();
    let tick = 100;
    const store = createDayPostcardsStore({
      indexedDB: mock.idb,
      now: () => ++tick,
      makeThumbnail: async (src) => ({
        mime: 'image/png',
        bytes: new Uint8Array(await src.blob.arrayBuffer()),
        width: 240,
        height: 135,
      }),
    });

    await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        store.save('2026-12-11', {
          blob: new Blob([new Uint8Array([i, i + 1])], { type: 'image/png' }),
          width: 1920,
          height: 1080,
          url: `https://arcward.app/r/lokon-fintis?shot=${i}`,
        }),
      ),
    );

    const day = await store.loadDay('2026-12-11');
    expect(day).toHaveLength(MAX_POSTCARDS_PER_DAY);
    expect(day.map((d) => d.url)).toEqual([
      '/r/lokon-fintis?shot=2',
      '/r/lokon-fintis?shot=3',
      '/r/lokon-fintis?shot=4',
      '/r/lokon-fintis?shot=5',
    ]);
    store.dispose();
  });

  it('tolerates blocked or missing IndexedDB without throwing', async () => {
    const store = createDayPostcardsStore({ indexedDB: null });
    expect(
      await store.save('2026-12-11', {
        blob: new Blob([new Uint8Array([1, 2])], { type: 'image/png' }),
        width: 320,
        height: 180,
        url: 'https://arcward.app/r/lokon-fintis',
      }),
    ).toBeNull();
    expect(await store.loadAll()).toEqual(new Map());
    store.dispose();
  });

  it('registers cleanly in save-registry and round-trips through world-file value-codec', () => {
    const reg = createGameSaveRegistry();
    const def = reg.ownerOf('idb', DAY_POSTCARDS_DB_NAME);
    expect(def?.name).toBe('day-postcards');
    expect(def?.kind).toBe('progress');

    const value: DayPostcardsRecord = {
      date: '2026-12-11',
      thumbnails: [makeThumb(64, 'a', 1700000000000)],
    };
    const rec: SaveRecord = {
      area: 'idb',
      db: DAY_POSTCARDS_DB_NAME,
      store: DAY_POSTCARDS_STORE_NAME,
      key: '2026-12-11',
      value,
    };
    expect(def?.validate([rec])).toEqual({ ok: true, problems: [] });

    const roundTripped = decodeValue(JSON.parse(JSON.stringify(encodeValue(value))));
    expect(roundTripped).toEqual(value);
  });
});

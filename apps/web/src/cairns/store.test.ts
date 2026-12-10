import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { type CairnSnapshot, RingCairnLog } from '@arcward/sim';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCairnPermalink,
  MAX_CAIRN_SEARCH_LENGTH,
  parseCairnPermalinkParam,
} from './permalink.ts';
import {
  cairnFileNameForRingKey,
  createCairnStore,
  MAX_CAIRN_SNAPSHOT_BYTES,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
} from './store.ts';

function makeMockOpfs(): {
  files: Map<string, string>;
  getRoot: () => Promise<OpfsDirectoryHandleLike>;
} {
  const files = new Map<string, string>();
  const dir: OpfsDirectoryHandleLike = {
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle(name, options) {
      if (!options?.create && !files.has(name)) {
        const err = new Error('File not found');
        err.name = 'NotFoundError';
        throw err;
      }
      const fh: OpfsFileHandleLike = {
        async getFile() {
          return {
            async text() {
              return files.get(name) ?? '';
            },
          };
        },
        async createWritable() {
          let buf = '';
          return {
            async write(data: string) {
              buf += data;
            },
            async close() {
              files.set(name, buf);
            },
          };
        },
      };
      return fh;
    },
  };
  return { files, getRoot: async () => dir };
}

function makeSnapshot(rk: string, circumferenceM: number): CairnSnapshot {
  const log = new RingCairnLog(rk);
  log.applyPlace(
    { ts0: 2, s: 14, u: -120, h: 5 },
    'beacon',
    {
      direction: 'spinward',
      subject: 'water',
      distance: '200m',
      glyph: 'wave',
    },
    420,
    circumferenceM,
    'local',
  );
  return log.exportSnapshot();
}

describe('apps/web/cairns/store', () => {
  it('writes and reloads validated snapshots via private OPFS and flushes on pagehide', async () => {
    const opfs = makeMockOpfs();
    const target = new EventTarget();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap = makeSnapshot(key, spec.circumferenceM);

    const store = createCairnStore({
      debounceMs: 5_000,
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: target,
    });
    expect(store.backend()).toBe('opfs');

    store.save(snap);
    const fileName = cairnFileNameForRingKey(key);
    expect(opfs.files.has(fileName)).toBe(false);

    target.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(() => {
      expect(opfs.files.has(fileName)).toBe(true);
    });
    store.dispose();

    const store2 = createCairnStore({
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: null,
    });
    const loaded = await store2.load(key, spec.circumferenceM);
    expect(loaded).toEqual(snap);
    store2.dispose();
  });

  it('recovers cleanly from corrupt JSON and tampered snapshots without throwing', async () => {
    const opfs = makeMockOpfs();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const fileName = cairnFileNameForRingKey(key);

    const reasons: string[] = [];
    const store = createCairnStore({
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: null,
      onRejected: (_rk, info) => reasons.push(info.reason),
    });

    opfs.files.set(fileName, '{not-valid-json');
    expect(await store.load(key, spec.circumferenceM)).toBeNull();
    expect(reasons).toEqual(['parse-error']);

    const tampered = makeSnapshot(key, spec.circumferenceM);
    const first = tampered.cairns[0];
    expect(first).toBeDefined();
    if (first) {
      (first.phrase as unknown as Record<string, string>).subject = 'free-text-xss';
    }
    opfs.files.set(fileName, JSON.stringify(tampered));
    expect(await store.load(key, spec.circumferenceM)).toBeNull();
    expect(reasons).toEqual(['parse-error', 'invalid-snapshot']);
    store.dispose();
  });

  it('falls back seamlessly to in-memory storage when OPFS throws and IndexedDB is absent', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap = makeSnapshot(key, spec.circumferenceM);

    const store = createCairnStore({
      debounceMs: 0,
      getOpfsRoot: async () => {
        throw new Error('SecurityError: OPFS blocked in private browsing');
      },
      indexedDB: null,
      eventTarget: null,
    });

    store.save(snap);
    await store.flush();
    expect(store.backend()).toBe('memory');
    expect(await store.load(key, spec.circumferenceM)).toEqual(snap);
    store.dispose();
  });

  it('coalesces rapid saves within the debounce window', async () => {
    vi.useFakeTimers();
    try {
      const opfs = makeMockOpfs();
      const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
      const key = ringKey(spec);
      const snap1 = makeSnapshot(key, spec.circumferenceM);

      const store = createCairnStore({
        debounceMs: 5_000,
        getOpfsRoot: opfs.getRoot,
        indexedDB: null,
        eventTarget: null,
      });

      store.save(snap1);
      store.save(snap1);
      expect(opfs.files.size).toBe(0);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(opfs.files.size).toBe(1);
      store.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes concurrent flush() calls so a second flush awaits the in-flight write (#1898)', async () => {
    const files = new Map<string, string>();
    let releaseClose!: () => void;
    let closeStarted = false;
    const dir: OpfsDirectoryHandleLike = {
      async getDirectoryHandle() {
        return dir;
      },
      async getFileHandle(name) {
        return {
          async getFile() {
            return {
              async text() {
                return files.get(name) ?? '';
              },
            };
          },
          async createWritable() {
            let buf = '';
            return {
              async write(data: string) {
                buf += data;
              },
              async close() {
                closeStarted = true;
                await new Promise<void>((r) => {
                  releaseClose = r;
                });
                files.set(name, buf);
              },
            };
          },
        };
      },
    };

    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap = makeSnapshot(key, spec.circumferenceM);
    const store = createCairnStore({
      debounceMs: 5_000,
      getOpfsRoot: async () => dir,
      indexedDB: null,
      eventTarget: null,
    });

    store.save(snap);
    const flush1 = store.flush();
    await vi.waitFor(() => {
      expect(closeStarted).toBe(true);
    });

    let flush2Resolved = false;
    const flush2 = store.flush().then(() => {
      flush2Resolved = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(flush2Resolved).toBe(false);

    releaseClose();
    await Promise.all([flush1, flush2]);
    expect(flush2Resolved).toBe(true);
    expect(files.has(cairnFileNameForRingKey(key))).toBe(true);
    store.dispose();
  });

  it('rejects oversized OPFS payloads before JSON.parse and guards invalid load/save inputs', async () => {
    const opfs = makeMockOpfs();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    opfs.files.set(cairnFileNameForRingKey(key), 'x'.repeat(MAX_CAIRN_SNAPSHOT_BYTES + 32));
    const rejected: string[] = [];
    const store = createCairnStore({
      debounceMs: 0,
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: null,
      onRejected: (_rk, info) => rejected.push(info.reason),
    });

    expect(await store.load(key, spec.circumferenceM)).toBeNull();
    expect(rejected).toEqual(['parse-error']);
    expect(await store.load(key, Number.NaN)).toBeNull();
    expect(await store.load(key, 0)).toBeNull();
    expect(() => store.save(null as unknown as CairnSnapshot)).not.toThrow();
    store.dispose();
  });
});

describe('apps/web/cairns/permalink', () => {
  it('builds exact @arcward/address permalinks and strictly validates ?cairn= tokens', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const phrase = {
      direction: 'spinward' as const,
      subject: 'cascade' as const,
      distance: '1km' as const,
      glyph: 'arch' as const,
    };
    const urlStr = buildCairnPermalink(
      spec,
      { kind: 'beacon', pos: { ts0: 10, s: 12, u: 45, h: 3 }, phrase },
      { origin: 'https://arcward.app' },
    );

    const url = new URL(urlStr);
    expect(url.origin).toBe('https://arcward.app');
    expect(url.pathname).toMatch(/^\/r\/amber-reach\//);
    expect(url.searchParams.get('flags')).toContain('signal-cairns');

    const parsed = parseCairnPermalinkParam(url.search);
    expect(parsed).toEqual({
      kind: 'beacon',
      phrase,
      label: 'Spinward · Cascade · 1 km · [Arch]',
    });

    expect(parseCairnPermalinkParam('?cairn=beacon.<script>alert(1)</script>')).toBeNull();
    expect(parseCairnPermalinkParam('?cairn=custom.0000')).toBeNull();
    expect(parseCairnPermalinkParam('?cairn=trail.zzzz')).toBeNull();
    expect(parseCairnPermalinkParam('?cairn=trail.00')).toBeNull();
    expect(parseCairnPermalinkParam('')).toBeNull();
  });

  it('preserves shared /w/ prefix, rejects unsafe non-http(s) origins, and bounds oversized search strings', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const phrase = {
      direction: 'spinward' as const,
      subject: 'cascade' as const,
      distance: '1km' as const,
      glyph: 'arch' as const,
    };

    const sharedUrl = buildCairnPermalink(
      spec,
      { kind: 'trail', pos: { ts0: 10, s: 12, u: 45, h: 3 }, phrase },
      { origin: 'https://arcward.app/', shared: true },
    );
    expect(sharedUrl).toMatch(/^https:\/\/arcward\.app\/w\/amber-reach\//);

    for (const badOrigin of ['javascript:alert(1)', 'null', 'data:text/html,hi', 'not a url']) {
      const safe = buildCairnPermalink(
        spec,
        { kind: 'beacon', pos: { ts0: 10, s: 12, u: 45, h: 3 }, phrase },
        { origin: badOrigin },
      );
      expect(safe).toMatch(/^\/r\/amber-reach\//);
      expect(safe).not.toContain('javascript:');
      expect(safe).not.toMatch(/^null\//);
    }

    expect(
      parseCairnPermalinkParam(`?cairn=trail.0000&pad=${'a'.repeat(MAX_CAIRN_SEARCH_LENGTH)}`),
    ).toBeNull();
    expect(parseCairnPermalinkParam(null as unknown as string)).toBeNull();
  });
});

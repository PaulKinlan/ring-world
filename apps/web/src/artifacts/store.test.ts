import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { type ArtifactSnapshot, RingArtifactLog } from '@arcward/sim';
import { describe, expect, it, vi } from 'vitest';
import { buildArtifactPermalink, parseArtifactPermalinkParam } from './permalink.ts';
import {
  artifactFileNameForRingKey,
  createArtifactStore,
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

function makeSnapshot(rk: string, circumferenceM: number): ArtifactSnapshot {
  const log = new RingArtifactLog(rk);
  log.applyPlaceBottle(
    { ts0: 2, s: 14, u: -120, h: 1 },
    {
      direction: 'spinward',
      subject: 'water',
      distance: '200m',
      glyph: 'wave',
    },
    120,
    circumferenceM,
    'local',
  );
  log.applyPlaceChime(
    { ts0: 2, s: 44, u: -90, h: 8 },
    'lydian',
    'glass',
    180,
    circumferenceM,
    'local',
  );
  return log.exportSnapshot();
}

describe('apps/web/artifacts/store & permalink (#194)', () => {
  it('writes and reloads validated snapshots via private OPFS and flushes on pagehide', async () => {
    const opfs = makeMockOpfs();
    const target = new EventTarget();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap = makeSnapshot(key, spec.circumferenceM);

    const store = createArtifactStore({
      debounceMs: 5_000,
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: target,
    });
    expect(store.backend()).toBe('opfs');

    store.save(snap);
    const fileName = artifactFileNameForRingKey(key);
    expect(opfs.files.has(fileName)).toBe(false);

    target.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(() => {
      expect(opfs.files.has(fileName)).toBe(true);
    });
    store.dispose();

    const store2 = createArtifactStore({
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
    const fileName = artifactFileNameForRingKey(key);

    const reasons: string[] = [];
    const store = createArtifactStore({
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: null,
      onRejected: (_rk, info) => reasons.push(info.reason),
    });

    opfs.files.set(fileName, '{bad-json');
    expect(await store.load(key, spec.circumferenceM)).toBeNull();
    expect(reasons).toEqual(['parse-error']);

    const wrongKeySnap = makeSnapshot('different-ring-key', spec.circumferenceM);
    opfs.files.set(fileName, JSON.stringify(wrongKeySnap));
    expect(await store.load(key, spec.circumferenceM)).toBeNull();
    expect(reasons).toEqual(['parse-error', 'invalid-snapshot']);
    store.dispose();
  });

  it('falls back to in-memory storage when OPFS and IndexedDB are unavailable', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap = makeSnapshot(key, spec.circumferenceM);

    const store = createArtifactStore({
      debounceMs: 0,
      getOpfsRoot: async () => {
        throw new Error('blocked');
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

  it('builds and validates strict Tier 1 bottle and chime permalinks without free text', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;

    const bottleUrl = buildArtifactPermalink(
      spec,
      {
        kind: 'bottle',
        pos: { ts0: 4, s: 12, u: 500, h: 1 },
        phrase: { direction: 'spinward', subject: 'water', distance: '200m', glyph: 'wave' },
      },
      { origin: 'https://arcward.app' },
    );
    expect(bottleUrl).toContain('flags=physical-artifacts');
    expect(bottleUrl).toContain('artifact=bottle.');

    const parsedBottle = parseArtifactPermalinkParam(new URL(bottleUrl).search);
    expect(parsedBottle).toEqual({
      kind: 'bottle',
      phrase: { direction: 'spinward', subject: 'water', distance: '200m', glyph: 'wave' },
      label: 'Spinward · Fresh water · 200 m · [Wave]',
    });

    const chimeUrl = buildArtifactPermalink(
      spec,
      {
        kind: 'chime',
        pos: { ts0: 4, s: 12, u: 500, h: 1 },
        scale: 'lydian',
        material: 'glass',
      },
      { origin: 'https://arcward.app' },
    );
    const parsedChime = parseArtifactPermalinkParam(new URL(chimeUrl).search);
    expect(parsedChime).toEqual({
      kind: 'chime',
      scale: 'lydian',
      material: 'glass',
      label: 'Lydian · Glass Chime',
    });

    expect(parseArtifactPermalinkParam('?artifact=bottle.zzzz')).toBeNull();
    expect(parseArtifactPermalinkParam('?artifact=chime.invalid.brass')).toBeNull();
    expect(parseArtifactPermalinkParam('?artifact=hello-world')).toBeNull();
  });

  it('serializes concurrent flush() calls without overlapping OPFS writers and awaits active writes before dispose()', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap1 = makeSnapshot(key, spec.circumferenceM);
    const log2 = new RingArtifactLog(key);
    log2.importSnapshot(snap1, spec.circumferenceM);
    log2.applyPlaceChime(
      { ts0: 2, s: 80, u: -50, h: 4 },
      'dorian',
      'brass',
      240,
      spec.circumferenceM,
      'local',
    );
    const snap2 = log2.exportSnapshot();

    const files = new Map<string, string>();
    let activeWriters = 0;
    let maxConcurrentWriters = 0;
    let releaseFirstWrite!: () => void;
    let firstWriteBlocked = false;
    let opfsDir!: OpfsDirectoryHandleLike;
    const firstWriteStarted = new Promise<void>((resolve) => {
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
              activeWriters++;
              maxConcurrentWriters = Math.max(maxConcurrentWriters, activeWriters);
              let buf = '';
              return {
                async write(data: string) {
                  buf += data;
                  if (!firstWriteBlocked) {
                    firstWriteBlocked = true;
                    resolve();
                    await new Promise<void>((r) => {
                      releaseFirstWrite = r;
                    });
                  }
                },
                async close() {
                  files.set(name, buf);
                  activeWriters--;
                },
              };
            },
          };
          return fh;
        },
      };
      opfsDir = dir;
    });
    const store = createArtifactStore({
      debounceMs: 5_000,
      getOpfsRoot: async () => opfsDir,
      indexedDB: null,
      eventTarget: null,
    });

    store.save(snap1);
    const flush1 = store.flush();
    await firstWriteStarted;

    // A flush() while pending is empty must still await the in-flight write (stop()/dispose() race).
    let idleFlushResolved = false;
    const idleFlush = store.flush().then(() => {
      idleFlushResolved = true;
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(idleFlushResolved).toBe(false);

    // A second save + flush arriving mid-write must wait and drain sequentially without overlap.
    store.save(snap2);
    let secondFlushResolved = false;
    const flush2 = store.flush().then(() => {
      secondFlushResolved = true;
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(secondFlushResolved).toBe(false);
    expect(maxConcurrentWriters).toBe(1);

    releaseFirstWrite();
    await Promise.all([flush1, idleFlush, flush2]);
    expect(idleFlushResolved).toBe(true);
    expect(secondFlushResolved).toBe(true);
    expect(maxConcurrentWriters).toBe(1);
    expect(store.backend()).toBe('opfs');

    // Final persisted file must contain snap2 (2 chimes).
    const loaded = await store.load(key, spec.circumferenceM);
    expect(loaded?.chimes).toHaveLength(2);

    // Degenerate circumferenceM returns null safely.
    expect(await store.load(key, 0)).toBeNull();
    expect(await store.load(key, Number.NaN)).toBeNull();
    store.dispose();
  });
});

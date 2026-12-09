import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { type ArtifactSnapshot, RingArtifactLog } from '@arcward/sim';
import { describe, expect, it, vi } from 'vitest';
import { shouldIgnoreArtifactHotkey } from './boot.ts';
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
    await new Promise((r) => setTimeout(r, 10));
    expect(opfs.files.has(fileName)).toBe(true);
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

  it('serializes concurrent flush() calls and guards doc.activeElement in shouldIgnoreArtifactHotkey (#1936)', async () => {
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
    const store = createArtifactStore({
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
    expect(files.has(artifactFileNameForRingKey(key))).toBe(true);
    store.dispose();

    // shouldIgnoreArtifactHotkey must respect editable document.activeElement even when e.target is non-editable.
    const fakeDoc = {
      activeElement: { tagName: 'INPUT', type: 'text', isContentEditable: false },
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(
      shouldIgnoreArtifactHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        fakeDoc,
      ),
    ).toBe(true);
  });
});

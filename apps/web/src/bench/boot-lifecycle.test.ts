// Deterministic Node unit tests for `wasm-residency-snapshot.ts` and boot-lifecycle targets (#5643).
// Runs with zero reliance on pre-built `apps/web/dist/` and zero raw `performance.now()`.
import { formatAddress, parseAddress } from '@arcward/address';
import { BUDGETS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { isDetmathSeedMessage } from '../integration/detmath-seed.ts';
import { classifySwPathname, classifySwRequest, isShellNavigationPathname } from '../sw.ts';
import {
  type OpfsDirectoryHandleLike,
  openOpfsTileCache,
  type SyncAccessHandleLike,
} from '../workers/opfs-tile-cache.ts';
import {
  analyzeChunkGraphMap,
  captureWebBootLifecycleSnapshot,
  computeStaticClosure,
  extractEmbeddedWasmBase64Blobs,
  extractEsModuleImports,
  normalizeAssetSpecifier,
} from './wasm-residency-snapshot.ts';

function createMockOpfsDir(): OpfsDirectoryHandleLike {
  let buf = new Uint8Array(0);
  const access: SyncAccessHandleLike = {
    getSize: () => buf.byteLength,
    read(target, opts) {
      const at = opts?.at ?? 0;
      const dst = new Uint8Array(target.buffer, target.byteOffset, target.byteLength);
      const count = Math.max(0, Math.min(dst.byteLength, buf.byteLength - at));
      dst.set(buf.subarray(at, at + count));
      return count;
    },
    write(source, opts) {
      const at = opts?.at ?? 0;
      const src = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
      const needed = at + src.byteLength;
      if (needed > buf.byteLength) {
        const next = new Uint8Array(needed);
        next.set(buf);
        buf = next;
      }
      buf.set(src, at);
      return src.byteLength;
    },
    truncate(newSize) {
      const next = new Uint8Array(newSize);
      next.set(buf.subarray(0, Math.min(newSize, buf.byteLength)));
      buf = next;
    },
    flush() {},
    close() {},
  };

  const dir: OpfsDirectoryHandleLike = {
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle() {
      return { createSyncAccessHandle: async () => access };
    },
  };
  return dir;
}

describe('web-boot-lifecycle snapshot analyzer (#5643)', () => {
  it('normalizes specifiers and extracts static vs dynamic ESM imports cleanly', () => {
    expect(normalizeAssetSpecifier('assets/index-1234.js', './shared-aaaa.js')).toBe(
      'assets/shared-aaaa.js',
    );
    expect(normalizeAssetSpecifier('assets/sub/worker.js', '../core-bbbb.js?v=1')).toBe(
      'assets/core-bbbb.js',
    );
    expect(normalizeAssetSpecifier('assets/index.js', 'https://example.com/a.js')).toBeNull();

    const code = [
      "import { a } from './shared-1111.js';",
      "import './polyfill-2222.js';",
      "export { b } from './reexport-3333.js';",
      "const lazy = () => import('./lazy-4444.js');",
    ].join('\n');

    const { staticImports, dynamicImports } = extractEsModuleImports('assets/index-0000.js', code);
    expect(staticImports).toEqual([
      'assets/polyfill-2222.js',
      'assets/reexport-3333.js',
      'assets/shared-1111.js',
    ]);
    expect(dynamicImports).toEqual(['assets/lazy-4444.js']);
  });

  it('computes exact static closures and counts SHA-256 WASM base64 duplication across synthetic worker graphs', () => {
    const wasmA = 'AGFzbQEAAAABBAFgAAADAgEABQMBAAEHEAEABmFkZAAAAAoJAQcAIAAgAGoL';
    const wasmB = 'AGFzbQEAAAABBAFgAAADAgEABQMBAAEHEAEAB3N1YgAAAAoJAQcAIAAgAGsL';

    const chunks: Record<string, string> = {
      'assets/index-aaaa.js': `import './core-1111.js'; export const x = 1;`,
      'assets/core-1111.js': `import './index-aaaa.js'; const w = "${wasmB}";`,
      'assets/lazy-extra.js': `const unused = "${wasmA}";`,
      'assets/worldgen-worker-2222.js': `import './detmath-3333.js'; const lazy = () => import('./lazy-extra.js');`,
      'assets/sim-worker-4444.js': `import './detmath-3333.js'; const s = 2;`,
      'assets/render-worker-5555.js': `import './detmath-3333.js'; const r = 3;`,
      'assets/net-worker-6666.js': `export const n = 4;`,
      'assets/audio-worklet-7777.js': `const a = "${wasmA}";`,
      'assets/detmath-3333.js': `export const d = "${wasmA}";`,
    };

    const indexHtml = '<!doctype html><script type="module" src="/assets/index-aaaa.js"></script>';

    const parseTimes: Record<string, number> = {
      'assets/index-aaaa.js': 2.5,
      'assets/core-1111.js': 1.5,
      'assets/worldgen-worker-2222.js': 3.0,
      'assets/sim-worker-4444.js': 2.0,
      'assets/render-worker-5555.js': 4.0,
      'assets/net-worker-6666.js': 0.5,
      'assets/audio-worklet-7777.js': 1.0,
      'assets/detmath-3333.js': 1.25,
      'assets/lazy-extra.js': 0.75,
    };

    const snap = analyzeChunkGraphMap({
      indexHtml,
      chunks,
      measureParseMs: (path) => parseTimes[path] ?? 0,
    });

    expect(snap.builtDistPresent).toBe(true);
    expect(snap.totalChunks).toBe(9);
    expect(snap.budgets).toEqual({
      firstViewMs: BUDGETS.firstViewMs,
      mainThreadBlockMs: BUDGETS.mainThreadBlockMs,
    });

    // index closure excludes lazy dynamic chunk.
    expect(snap.graphs.index.chunkPaths).toEqual(['assets/core-1111.js', 'assets/index-aaaa.js']);
    expect(snap.graphs.index.coldParseMs).toBeCloseTo(4.0, 3);

    // worldgen closure includes detmath-3333.js, excludes lazy-extra.js.
    expect(snap.graphs.worldgen.chunkPaths).toEqual([
      'assets/detmath-3333.js',
      'assets/worldgen-worker-2222.js',
    ]);
    expect(snap.graphs.worldgen.coldParseMs).toBeCloseTo(4.25, 3);

    // wasmA appears in lazy-extra, audio-worklet, detmath (3 blobs); wasmB appears once (4 total, 2 unique -> 2.0x).
    expect(extractEmbeddedWasmBase64Blobs(chunks['assets/detmath-3333.js'] ?? '')).toHaveLength(1);
    expect(snap.wasmDuplication.uniqueHashes).toBe(2);
    expect(snap.wasmDuplication.totalBlobs).toBe(4);
    expect(snap.wasmDuplication.duplicationFactor).toBe(2);
    expect(snap.wasmDuplication.wastedBase64Bytes).toBe(2 * wasmA.length);
    expect(snap.wasmDuplication.topDuplicates[0]?.count).toBe(3);

    // Cycle safety in computeStaticClosure.
    const cyclicMap = new Map([
      ['a.js', { staticImports: ['b.js'] }],
      ['b.js', { staticImports: ['a.js'] }],
    ]);
    expect(computeStaticClosure('a.js', cyclicMap)).toEqual(['a.js', 'b.js']);
  });

  it('returns an empty snapshot cleanly when dist/ is absent', () => {
    const snap = captureWebBootLifecycleSnapshot('/nonexistent-arcward-dist-5643');
    expect(snap.builtDistPresent).toBe(false);
    expect(snap.totalChunks).toBe(0);
    expect(snap.wasmDuplication.totalBlobs).toBe(0);
    expect(snap.graphs.index.chunkCount).toBe(0);
  });

  it('exercises OPFS tile cache, SW router, SPA address parse, and detmath-seed guard cleanly in Node', async () => {
    const cache = await openOpfsTileCache({
      version: 1,
      slotBytes: 1024,
      maxBytes: 4096,
      getDirectory: async () => createMockOpfsDir(),
    });
    expect(cache.available).toBe(true);
    const key = { generatorId: 'terr', ringHash: 'abc123', version: 1, lod: 0, tx: 4, tz: -2 };
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
    expect(cache.put(key, payload)).toBe(true);
    expect(cache.get(key)).toEqual(payload);
    expect(cache.get({ ...key, tx: 99 })).toBeNull();
    cache.close();

    expect(classifySwPathname('/assets/index-abcd1234.js')).toBe('immutable');
    expect(classifySwPathname('/assets/models/manifest.json')).toBe('manifest');
    expect(isShellNavigationPathname('/r/amber-arc')).toBe(true);
    expect(
      classifySwRequest(
        {
          method: 'GET',
          url: 'https://arcward.app/r/amber-arc',
          mode: 'navigate',
          destination: 'document',
          headers: new Headers(),
        },
        'https://arcward.app',
      ),
    ).toBe('navigation');
    expect(classifySwPathname('/api/health')).toBe('bypass');

    const parsed = parseAddress('https://arcward.app/r/amber-arc?flags=caves-lighting,weather');
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) {
      expect(parsed.ring).toBe('amber-arc');
      expect(formatAddress(parsed)).toContain('/r/amber-arc');
    }

    expect(isDetmathSeedMessage({ __arcwardDetmathSeed: true, modules: {} })).toBe(false);
  });
});

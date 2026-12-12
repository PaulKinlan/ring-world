import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { fingerprint } from '../lib/fingerprint.ts';
import { insertStatement, planBatch } from '../routes/obs.ts';
import { batch } from '../test/samples.ts';
import { formatResolvedFrame, framePathname } from './frames.ts';
import {
  createAssetsMapStore,
  createCompositeMapStore,
  createR2MapStore,
  decodeMappings,
  decodeVlqValue,
  isBlockedSourceMapPath,
  lookupPosition,
  normaliseSourcePath,
  type ParsedSourceMap,
  parseSourceMap,
  parseStackFrame,
  privateMapPath,
  r2MapKey,
  resolveStack,
  type SourceMapStore,
} from './index.ts';

/** Encodes one signed integer to Base64 VLQ (test helper). */
function encodeVlq(value: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let v = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = '';
  do {
    let digit = v & 31;
    v >>>= 5;
    if (v > 0) digit |= 32;
    out += alphabet[digit];
  } while (v > 0);
  return out;
}

function makeTestMap(
  entries: Array<{
    genLine: number;
    genCol: number;
    sourceIdx: number;
    origLine: number;
    origCol: number;
    nameIdx?: number;
  }>,
  sources: string[],
  names: string[] = [],
  sourceRoot?: string,
): string {
  const maxLine = entries.reduce((m, e) => Math.max(m, e.genLine), 0);
  let prevSource = 0;
  let prevOrigLine = 0;
  let prevOrigCol = 0;
  let prevName = 0;
  const lines: string[] = [];

  for (let line = 0; line <= maxLine; line++) {
    let prevGenCol = 0;
    const segs = entries
      .filter((e) => e.genLine === line)
      .sort((a, b) => a.genCol - b.genCol)
      .map((e) => {
        let s =
          encodeVlq(e.genCol - prevGenCol) +
          encodeVlq(e.sourceIdx - prevSource) +
          encodeVlq(e.origLine - prevOrigLine) +
          encodeVlq(e.origCol - prevOrigCol);
        prevGenCol = e.genCol;
        prevSource = e.sourceIdx;
        prevOrigLine = e.origLine;
        prevOrigCol = e.origCol;
        if (e.nameIdx !== undefined) {
          s += encodeVlq(e.nameIdx - prevName);
          prevName = e.nameIdx;
        }
        return s;
      });
    lines.push(segs.join(','));
  }

  return JSON.stringify({
    version: 3,
    ...(sourceRoot ? { sourceRoot } : {}),
    sources,
    names,
    mappings: lines.join(';'),
  });
}

describe('VLQ decoding', () => {
  it('round-trips zero, small, negative and multi-byte values', () => {
    for (const v of [0, 1, -1, 15, -15, 16, -16, 1234, -4096, 100_000]) {
      const encoded = encodeVlq(v);
      const decoded = decodeVlqValue(encoded, 0);
      expect(decoded).toEqual({ value: v, next: encoded.length });
    }
  });

  it('returns null on invalid characters or truncated continuation bytes', () => {
    expect(decodeVlqValue('!', 0)).toBeNull();
    // 'g' is index 32 -> continuation bit set with no following digit.
    expect(decodeVlqValue('g', 0)).toBeNull();
    expect(decodeMappings('AAAA,!bad,CACA;AAAA')).toHaveLength(2);
  });
});

describe('Source Map v3 lookup', () => {
  it('resolves exact and greatest-lower-bound columns with names and sourceRoot', () => {
    const mapJson = makeTestMap(
      [
        { genLine: 0, genCol: 0, sourceIdx: 0, origLine: 10, origCol: 2, nameIdx: 0 },
        { genLine: 0, genCol: 20, sourceIdx: 0, origLine: 14, origCol: 4, nameIdx: 1 },
        { genLine: 2, genCol: 8, sourceIdx: 1, origLine: 41, origCol: 6, nameIdx: 2 },
      ],
      ['../../packages/sim/src/core/path.ts', '../../apps/web/src/app.ts'],
      ['startPath', 'stepPath', 'startApp'],
    );
    const map = parseSourceMap(mapJson);
    expect(map).not.toBeNull();
    if (!map) return;

    // Exact match on line 1, col 1 (0-based 0, 0)
    expect(lookupPosition(map, 1, 1)).toEqual({
      source: 'packages/sim/src/core/path.ts',
      line: 11,
      column: 3,
      name: 'startPath',
    });
    // Greatest lower bound: col 25 (0-based 24) falls into segment at genCol 20
    expect(lookupPosition(map, 1, 25)).toEqual({
      source: 'packages/sim/src/core/path.ts',
      line: 15,
      column: 5,
      name: 'stepPath',
    });
    // Line 3, col 12 (0-based 2, 11) -> genCol 8
    expect(lookupPosition(map, 3, 12)).toEqual({
      source: 'apps/web/src/app.ts',
      line: 42,
      column: 7,
      name: 'startApp',
    });
    // Empty line 2 -> null; column before first segment on line 3 -> null
    expect(lookupPosition(map, 2, 1)).toBeNull();
    expect(lookupPosition(map, 3, 5)).toBeNull();
  });

  it('normalises source paths cleanly', () => {
    expect(normaliseSourcePath('../../packages/render/src/sky/pass.ts?v=1')).toBe(
      'packages/render/src/sky/pass.ts',
    );
    expect(normaliseSourcePath('src/app.ts', 'apps/web/')).toBe('apps/web/src/app.ts');
  });

  it('rejects malformed or non-v3 source maps', () => {
    expect(parseSourceMap('{bad')).toBeNull();
    expect(parseSourceMap(JSON.stringify({ version: 2, sources: [], mappings: '' }))).toBeNull();
  });
});

describe('stack resolution and fingerprinting', () => {
  it('resolves V8 and SpiderMonkey stacks and produces identical fingerprints across builds', async () => {
    const mapBuildA = makeTestMap(
      [
        { genLine: 0, genCol: 40, sourceIdx: 0, origLine: 51, origCol: 4, nameIdx: 0 },
        { genLine: 0, genCol: 90, sourceIdx: 1, origLine: 118, origCol: 2, nameIdx: 1 },
      ],
      ['../../packages/sim/src/core/path.ts', '../../apps/web/src/app.ts'],
      ['stepPath', 'startApp'],
    );
    // Second build with completely different minified line/column and chunk hash.
    const mapBuildB = makeTestMap(
      [
        { genLine: 4, genCol: 12, sourceIdx: 0, origLine: 51, origCol: 4, nameIdx: 0 },
        { genLine: 9, genCol: 3, sourceIdx: 1, origLine: 118, origCol: 2, nameIdx: 1 },
      ],
      ['../../packages/sim/src/core/path.ts', '../../apps/web/src/app.ts'],
      ['stepPath', 'startApp'],
    );

    const parsedA = parseSourceMap(mapBuildA);
    const parsedB = parseSourceMap(mapBuildB);
    const store: SourceMapStore = {
      async get(path) {
        if (path === '/assets/main-1111aaaa.js') return parsedA;
        if (path === '/assets/chunk-9999zzzz.js') return parsedB;
        return null;
      },
    };

    const stackA = [
      'TypeError: Cannot read properties of undefined',
      '    at r (https://arcward.app/assets/main-1111aaaa.js:1:45)',
      '    at t (https://arcward.app/assets/main-1111aaaa.js:1:95)',
      '    at unmapped (https://arcward.app/assets/vendor-12345678.js:2:10)',
    ].join('\n');

    const stackB = [
      'r@https://arcward.app/assets/chunk-9999zzzz.js:5:13',
      't@https://arcward.app/assets/chunk-9999zzzz.js:10:4',
    ].join('\n');

    const resA = await resolveStack(stackA, store);
    const resB = await resolveStack(stackB, store);

    expect(resA.resolvedCount).toBe(2);
    expect(resA.resolved).toContain('at stepPath (packages/sim/src/core/path.ts:52:5)');
    expect(resA.resolved).toContain('at startApp (apps/web/src/app.ts:119:3)');
    // Unmapped frame is preserved intact.
    expect(resA.resolved).toContain('vendor-12345678.js:2:10');

    expect(resB.resolvedCount).toBe(2);
    expect(resB.resolved).toContain('at stepPath (packages/sim/src/core/path.ts:52:5)');

    // Fingerprints of resolved stacks match across different chunk names and hashes!
    const fpA = await fingerprint(
      'TypeError: bad value 42',
      resA.resolved.split('\n').slice(0, 3).join('\n'),
    );
    const fpB = await fingerprint('TypeError: bad value 99', resB.resolved);
    expect(fpA).toBe(fpB);
  });

  it('resolves anonymous async V8 frames and keeps unnamed-mapping fingerprints stable across builds', async () => {
    const mapA = parseSourceMap(
      makeTestMap(
        [{ genLine: 0, genCol: 10, sourceIdx: 0, origLine: 20, origCol: 2 }],
        ['../../apps/web/src/app.ts'],
      ),
    );
    const mapB = parseSourceMap(
      makeTestMap(
        [{ genLine: 2, genCol: 4, sourceIdx: 0, origLine: 20, origCol: 2 }],
        ['../../apps/web/src/app.ts'],
      ),
    );
    const store: SourceMapStore = {
      async get(p) {
        if (p === '/assets/a-1111aaaa.js') return mapA;
        if (p === '/assets/b-2222bbbb.js') return mapB;
        return null;
      },
    };

    const stackA = [
      'Error: boom',
      '    at async https://arcward.app/assets/a-1111aaaa.js:1:12',
      '    at minifiedA (https://arcward.app/assets/a-1111aaaa.js:1:12)',
    ].join('\n');
    const stackB = [
      'Error: boom',
      '    at async https://arcward.app/assets/b-2222bbbb.js:3:5',
      '    at minifiedB (https://arcward.app/assets/b-2222bbbb.js:3:5)',
    ].join('\n');

    const resA = await resolveStack(stackA, store);
    const resB = await resolveStack(stackB, store);
    expect(resA.resolvedCount).toBe(2);
    expect(resB.resolvedCount).toBe(2);
    expect(resA.resolved).not.toContain('minifiedA');
    expect(resB.resolved).not.toContain('minifiedB');
    expect(resA.frames[1]?.generated.fn).toBe('minifiedA');
    expect(resA.resolved).toContain('at apps/web/src/app.ts:21:3');
    expect(await fingerprint('Error: boom', resA.resolved)).toBe(
      await fingerprint('Error: boom', resB.resolved),
    );
  });
});

describe('private source map store and public path guard', () => {
  it('blocks public access to .map files and /__sourcemaps__/*', () => {
    expect(isBlockedSourceMapPath('/assets/main-3f9a1c2b.js.map')).toBe(true);
    expect(isBlockedSourceMapPath('/assets/main.JS.MAP')).toBe(true);
    expect(isBlockedSourceMapPath('/assets/main.js%2emap')).toBe(true);
    expect(isBlockedSourceMapPath('/assets/main.js%252emap')).toBe(true);
    expect(isBlockedSourceMapPath('/assets/main.js.map/.')).toBe(true);
    expect(isBlockedSourceMapPath('/assets/main.js.map/foo/..')).toBe(true);
    expect(isBlockedSourceMapPath('/assets/main.js.map%00')).toBe(true);
    expect(isBlockedSourceMapPath('/__sourcemaps__')).toBe(true);
    expect(isBlockedSourceMapPath('/__sourcemaps__/assets/main.js.map')).toBe(true);
    expect(isBlockedSourceMapPath('//__sourcemaps__/assets/main.js')).toBe(true);
    expect(isBlockedSourceMapPath('/./__sourcemaps__/assets/main.js')).toBe(true);
    expect(isBlockedSourceMapPath('/assets/../__sourcemaps__/assets/main.js')).toBe(true);
    expect(isBlockedSourceMapPath('/__sourcemaps__/../index.html')).toBe(true);
    expect(isBlockedSourceMapPath('/%255f%255fsourcemaps%255f%255f/assets/main.js')).toBe(true);
    expect(isBlockedSourceMapPath('/%E0%A4%A/%5f%5fsourcemaps%5f%5f/assets/main.js')).toBe(true);
    expect(isBlockedSourceMapPath('/\\__sourcemaps__\\assets\\main.js')).toBe(true);
    expect(isBlockedSourceMapPath('/assets/main-3f9a1c2b.js')).toBe(false);
    expect(isBlockedSourceMapPath('/assets/sitemap.xml')).toBe(false);
    expect(isBlockedSourceMapPath('/r/amber-hollow')).toBe(false);
  });

  it('guards NaN/non-finite store limits and cancels non-OK asset bodies (#680)', async () => {
    let errorBodyCancelled = false;
    const errorStream = new ReadableStream<Uint8Array>({
      cancel() {
        errorBodyCancelled = true;
      },
    });
    const mapJson = makeTestMap(
      [{ genLine: 0, genCol: 0, sourceIdx: 0, origLine: 0, origCol: 0 }],
      ['src/a.ts'],
    );
    let fetches = 0;
    const assets: Pick<Fetcher, 'fetch'> = {
      async fetch(input) {
        fetches++;
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/missing.js.map')) {
          return new Response(errorStream, { status: 404 });
        }
        return new Response(mapJson, { status: 200 });
      },
    };

    const store = createAssetsMapStore(assets, 'https://arcward.app', {
      maxEntries: Number.NaN,
      maxMapBytes: Number.NaN,
    });
    expect(await store.get('/assets/missing.js')).toBeNull();
    expect(errorBodyCancelled).toBe(true);

    // LRU cap still falls back to DEFAULT_MAX_CACHED_MAPS (32) rather than disabling eviction.
    for (let i = 0; i < 34; i++) {
      expect(await store.get(`/assets/chunk-${i}.js`)).not.toBeNull();
    }
    const fetchesBeforeRecheck = fetches;
    expect(await store.get('/assets/chunk-0.js')).not.toBeNull();
    expect(fetches).toBe(fetchesBeforeRecheck + 1);
  });

  it('parses V8/SM frames in linear time without regex ReDoS (#680)', async () => {
    expect(
      parseStackFrame('    at Object.fn (alias) (https://arcward.app/assets/a.js:12:34)'),
    ).toEqual({
      raw: '    at Object.fn (alias) (https://arcward.app/assets/a.js:12:34)',
      fn: 'Object.fn (alias)',
      file: 'https://arcward.app/assets/a.js',
      pathname: '/assets/a.js',
      line: 12,
      column: 34,
    });
    expect(parseStackFrame('@https://arcward.app/assets/anon.js:3:4')).toEqual({
      raw: '@https://arcward.app/assets/anon.js:3:4',
      fn: '',
      file: 'https://arcward.app/assets/anon.js',
      pathname: '/assets/anon.js',
      line: 3,
      column: 4,
    });
    expect(
      parseStackFrame('fn@https://arcward.app/assets/a.js:999999999999999999999:1'),
    ).toBeNull();

    // Adversarial backtracking shapes must complete in linear time (budget: < 5 ms; fail at 10x per AGENTS.md rule 9).
    const adversarialV8 = `    at ${'a ('.repeat(1200)}https://arcward.app/assets/a.js:1`;
    const adversarialSm = `${'a@'.repeat(1200)}https://arcward.app/assets/a.js:1`;
    const oversized = `    at f (https://arcward.app/assets/${'x'.repeat(5000)}.js:1:1)`;
    expect(parseStackFrame(adversarialV8)).toBeNull();
    expect(parseStackFrame(adversarialSm)).toBeNull();
    expect(parseStackFrame(oversized)).toBeNull();
    const m = await measureBudget(
      () => {
        parseStackFrame(adversarialV8);
        parseStackFrame(adversarialSm);
        parseStackFrame(oversized);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.info(
      `sourcemap parseStackFrame ReDoS guard: best ${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)}`,
    );
    expect(m.normalisedMs).toBeLessThan(50);
  });

  it('rejects traversal, URL-encodes double-encoded segments, and enforces streaming byte limits', async () => {
    expect(privateMapPath('/assets/main-3f9a1c2b.js')).toBe(
      '/__sourcemaps__/assets/main-3f9a1c2b.js.map',
    );
    expect(privateMapPath('/assets/../secret.js')).toBeNull();
    expect(privateMapPath('/assets/image.png')).toBeNull();

    // Double-encoded traversal stays URL-encoded inside /__sourcemaps__/ rather than escaping.
    const doubleEncoded = privateMapPath('/assets/%252e%252e/%252e%252e/secret.js');
    expect(doubleEncoded).not.toBeNull();
    const resolvedUrl = new URL(doubleEncoded as string, 'https://arcward.app');
    expect(resolvedUrl.pathname.startsWith('/__sourcemaps__/')).toBe(true);

    // `#` and `?` inside filenames are percent-encoded instead of becoming URL delimiters.
    const special = privateMapPath('/assets/chunk%231.js');
    expect(special).toBe('/__sourcemaps__/assets/chunk%231.js.map');
    expect(new URL(special as string, 'https://arcward.app').hash).toBe('');

    // Streaming byte limit cancels oversized bodies without buffering the whole payload.
    let cancelled = false;
    let chunksPulled = 0;
    const bigStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled++;
        controller.enqueue(new Uint8Array(64).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    const bigAssets: Pick<Fetcher, 'fetch'> = {
      async fetch() {
        return new Response(bigStream, { status: 200 });
      },
    };
    const boundedStore = createAssetsMapStore(bigAssets, 'https://arcward.app', {
      maxMapBytes: 100,
    });
    expect(await boundedStore.get('/assets/huge.js')).toBeNull();
    expect(cancelled).toBe(true);
    // ReadableStream's default highWaterMark pre-pulls at most one extra chunk before cancel().
    expect(chunksPulled).toBeLessThanOrEqual(3);

    const mapJson = makeTestMap(
      [{ genLine: 0, genCol: 0, sourceIdx: 0, origLine: 0, origCol: 0 }],
      ['src/a.ts'],
    );
    let fetches = 0;
    const assets: Pick<Fetcher, 'fetch'> = {
      async fetch(input) {
        fetches++;
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (
          url.endsWith('/__sourcemaps__/assets/a.js.map') ||
          url.endsWith('/__sourcemaps__/assets/b.js.map')
        ) {
          return new Response(mapJson, { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    };

    const store = createAssetsMapStore(assets, 'https://arcward.app', { maxEntries: 2 });
    expect(await store.get('/assets/a.js')).not.toBeNull();
    expect(await store.get('/assets/a.js')).not.toBeNull();
    expect(fetches).toBe(1); // cached hit

    expect(await store.get('/assets/missing.js')).toBeNull();
    expect(await store.get('/assets/missing.js')).toBeNull();
    expect(fetches).toBe(2); // cached miss

    // Adding a 3rd entry evicts the least-recently-used (`/assets/a.js`).
    expect(await store.get('/assets/b.js')).not.toBeNull();
    expect(fetches).toBe(3);
    expect(await store.get('/assets/a.js')).not.toBeNull();
    expect(fetches).toBe(4);
  });
});

describe('collector obs ingest wiring and deploy map relocation', () => {
  it('resolves stacks in planBatch, keeps raw stack, and fingerprints by resolved frames across builds', async () => {
    const mapA = makeTestMap(
      [{ genLine: 0, genCol: 4, sourceIdx: 0, origLine: 41, origCol: 2, nameIdx: 0 }],
      ['../../packages/sim/src/step.ts'],
      ['stepSim'],
    );
    const mapB = makeTestMap(
      [{ genLine: 0, genCol: 12, sourceIdx: 0, origLine: 41, origCol: 2, nameIdx: 0 }],
      ['../../packages/sim/src/step.ts'],
      ['stepSim'],
    );
    const assets: Pick<Fetcher, 'fetch'> = {
      async fetch(input) {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/__sourcemaps__/assets/sim-11aa22bb.js.map')) {
          return new Response(mapA, { status: 200 });
        }
        if (url.endsWith('/__sourcemaps__/assets/sim-99ff88ee.js.map')) {
          return new Response(mapB, { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    };
    const store = createAssetsMapStore(assets, 'https://arcward.app');

    const planA = await planBatch(
      batch([
        {
          k: 'error',
          th: 'sim',
          t: 1,
          msg: 'terrain height NaN at 12',
          stack:
            'Error: terrain height NaN at 12\n    at a (https://arcward.app/assets/sim-11aa22bb.js:1:5)\n    at loop (https://arcward.app/assets/other.js?token=secret:9:1)',
        },
      ]),
      'preview',
      1000,
      store,
    );
    const planB = await planBatch(
      batch([
        {
          k: 'error',
          th: 'sim',
          t: 2,
          msg: 'terrain height NaN at 99',
          stack:
            'Error: terrain height NaN at 99\n    at z (https://arcward.app/assets/sim-99ff88ee.js:1:13)\n    at loop (https://arcward.app/assets/other.js?token=secret:9:1)',
        },
      ]),
      'preview',
      2000,
      store,
    );

    const errA = planA.rows[0]?.values;
    const errB = planB.rows[0]?.values;
    expect(errA?.stack).toContain('sim-11aa22bb.js:1:5');
    expect(errA?.stack).not.toContain('secret');
    expect(errA?.resolved_stack).toContain('at stepSim (packages/sim/src/step.ts:42:3)');
    expect(errA?.resolved_stack).not.toContain('secret');
    expect(errB?.resolved_stack).toContain('at stepSim (packages/sim/src/step.ts:42:3)');
    // Two different builds & minified function names share the exact same fingerprint.
    expect(errA?.fingerprint).toBe(errB?.fingerprint);
  });

  it('keeps distinct fingerprints for unnamed mappings at different sites in the same file while matching across builds', async () => {
    const mapBuild1 = makeTestMap(
      [
        { genLine: 0, genCol: 4, sourceIdx: 0, origLine: 41, origCol: 2 },
        { genLine: 0, genCol: 20, sourceIdx: 0, origLine: 209, origCol: 8 },
      ],
      ['../../packages/sim/src/step.ts'],
    );
    const mapBuild2 = makeTestMap(
      [{ genLine: 0, genCol: 10, sourceIdx: 0, origLine: 41, origCol: 2 }],
      ['../../packages/sim/src/step.ts'],
    );
    const assets: Pick<Fetcher, 'fetch'> = {
      async fetch(input) {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/__sourcemaps__/assets/sim-aaaa1111.js.map')) {
          return new Response(mapBuild1, { status: 200 });
        }
        if (url.endsWith('/__sourcemaps__/assets/sim-bbbb2222.js.map')) {
          return new Response(mapBuild2, { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    };
    const store = createAssetsMapStore(assets, 'https://arcward.app');

    const siteA1 = await planBatch(
      batch([
        {
          k: 'error',
          th: 'sim',
          t: 1,
          msg: 'invalid state',
          stack: 'Error: invalid state\n    at a (https://arcward.app/assets/sim-aaaa1111.js:1:5)',
        },
      ]),
      'preview',
      1000,
      store,
    );
    const siteA2 = await planBatch(
      batch([
        {
          k: 'error',
          th: 'sim',
          t: 2,
          msg: 'invalid state',
          stack: 'Error: invalid state\n    at z (https://arcward.app/assets/sim-bbbb2222.js:1:11)',
        },
      ]),
      'preview',
      2000,
      store,
    );
    const siteB1 = await planBatch(
      batch([
        {
          k: 'error',
          th: 'sim',
          t: 3,
          msg: 'invalid state',
          stack: 'Error: invalid state\n    at b (https://arcward.app/assets/sim-aaaa1111.js:1:21)',
        },
      ]),
      'preview',
      3000,
      store,
    );

    const fpA1 = siteA1.rows[0]?.values.fingerprint;
    const fpA2 = siteA2.rows[0]?.values.fingerprint;
    const fpB1 = siteB1.rows[0]?.values.fingerprint;
    expect(fpA1).toBe(fpA2);
    expect(fpA1).not.toBe(fpB1);
    expect(siteA1.rows[0]?.values.resolved_stack).toContain('at packages/sim/src/step.ts:42:3');
    expect(siteB1.rows[0]?.values.resolved_stack).toContain('at packages/sim/src/step.ts:210:9');
  });

  it('preserves existing resolved_stack on conflict when a later occurrence is unresolved', () => {
    let capturedSql = '';
    const fakeDb = {
      prepare(sql: string) {
        capturedSql = sql;
        return { bind: () => ({}) };
      },
    } as unknown as D1Database;
    insertStatement(fakeDb, {
      table: 'errors',
      values: {
        id: '1',
        fingerprint: 'fp',
        first_seen: 1,
        last_seen: 1,
        count: 1,
        message: 'm',
        stack: 's',
        resolved_stack: null,
        build: 'b',
        gen: 'g',
        address: '',
        gpu: '',
        thread: 'main',
        session: 'sess',
      },
    });
    expect(capturedSql).toContain(
      'resolved_stack = COALESCE(excluded.resolved_stack, errors.resolved_stack)',
    );
  });

  it('relocates .map files into __sourcemaps__/ and strips sourceMappingURL without shifting lines', async () => {
    const { relocateSourceMaps } = (await import(
      new URL('../../scripts/build-for-deploy.mjs', import.meta.url).href
    )) as { relocateSourceMaps(distDir: string): number };
    const dir = mkdtempSync(join(tmpdir(), 'arcward-smap-build-'));
    try {
      mkdirSync(join(dir, 'assets'), { recursive: true });
      writeFileSync(
        join(dir, 'assets', 'main-abc12345.js'),
        'line1();\nline2();\n//# sourceMappingURL=main-abc12345.js.map\n',
      );
      writeFileSync(join(dir, 'assets', 'main-abc12345.js.map'), '{"version":3,"mappings":""}');
      writeFileSync(join(dir, 'index.html'), '<!doctype html>');

      expect(relocateSourceMaps(dir)).toBe(1);
      expect(existsSync(join(dir, 'assets', 'main-abc12345.js.map'))).toBe(false);
      expect(
        readFileSync(join(dir, '__sourcemaps__', 'assets', 'main-abc12345.js.map'), 'utf8'),
      ).toBe('{"version":3,"mappings":""}');
      expect(readFileSync(join(dir, 'assets', 'main-abc12345.js'), 'utf8')).toBe(
        'line1();\nline2();',
      );

      // Re-running is idempotent and leaves __sourcemaps__ untouched.
      expect(relocateSourceMaps(dir)).toBe(0);
      expect(existsSync(join(dir, '__sourcemaps__', 'assets', 'main-abc12345.js.map'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolveStack handles non-finite maxFrames safely and preserves tail frames past the cap without extra parsing', async () => {
    let fetches = 0;
    const store: SourceMapStore = {
      async get() {
        fetches++;
        return null;
      },
    };
    const tailFrames = Array.from(
      { length: 25 },
      (_, i) => `    at f${i} (https://arcward.app/assets/a.js:${i + 1}:1)`,
    );
    const stack = ['Error: boom', ...tailFrames].join('\n');
    const res = await resolveStack(stack, store, { maxFrames: 2 });
    expect(fetches).toBe(2);
    expect(res.frames).toHaveLength(2);
    expect(res.resolved).toBe(stack);

    const nanRes = await resolveStack(stack, store, { maxFrames: Number.NaN });
    expect(nanRes.frames).toHaveLength(10);
  });

  it('guards non-string/nullish inputs, NaN maxFrames cap bypass, and throwing stores', async () => {
    expect(decodeVlqValue(null as unknown as string, 0)).toBeNull();
    expect(decodeVlqValue('AAAA', -1)).toBeNull();
    expect(decodeMappings(null as unknown as string)).toEqual([[]]);
    expect(normaliseSourcePath(null as unknown as string, null as unknown as string)).toBe('');
    expect(parseSourceMap(null as unknown as string)).toBeNull();
    expect(lookupPosition(null as unknown as ParsedSourceMap, 1, 1)).toBeNull();
    expect(framePathname(null as unknown as string)).toBeNull();
    expect(parseStackFrame(null as unknown as string)).toBeNull();
    expect(
      formatResolvedFrame(null as unknown as string, Number.NaN, -2, null as unknown as string),
    ).toBe('    at <unknown>:0:0');
    expect(isBlockedSourceMapPath(null as unknown as string)).toBe(true);
    expect(privateMapPath(null as unknown as string)).toBeNull();

    const nullStore = createAssetsMapStore(
      null as unknown as Pick<Fetcher, 'fetch'>,
      'https://arcward.app',
      null,
    );
    expect(await nullStore.get('/assets/main.js')).toBeNull();

    let calls = 0;
    const throwingStore: SourceMapStore = {
      async get() {
        calls++;
        throw new Error('store offline');
      },
    };
    const bigStack = Array.from(
      { length: 20 },
      (_, i) => `    at f${i} (https://arcward.app/assets/a.js:${i + 1}:1)`,
    ).join('\n');
    const res = await resolveStack(bigStack, throwingStore, { maxFrames: Number.NaN });
    expect(res.resolvedCount).toBe(0);
    expect(calls).toBe(10); // DEFAULT_MAX_RESOLVED_FRAMES, NOT bypassed to 20!

    const nullStackRes = await resolveStack(null as unknown as string, throwingStore, null);
    expect(nullStackRes.resolved).toBe('');
    expect(nullStackRes.frames).toEqual([]);

    // Control chars (raw or percent-encoded), array JSON maps, and non-HTTP origins must be rejected.
    expect(privateMapPath('/assets/main\r\n.js')).toBeNull();
    expect(privateMapPath('/assets/main%0a.js')).toBeNull();
    expect(parseSourceMap('[]')).toBeNull();
    let fetchedNonHttp = 0;
    const fileOriginStore = createAssetsMapStore(
      {
        async fetch() {
          fetchedNonHttp++;
          return new Response('{}');
        },
      },
      'file:///etc',
    );
    expect(await fileOriginStore.get('/assets/main.js')).toBeNull();
    expect(fetchedNonHttp).toBe(0);
  });

  it('r2MapKey validates buildId and script paths while rejecting traversal and non-JS paths', () => {
    expect(r2MapKey('abc1234', '/assets/main-abc12345.js')).toBe(
      'sourcemaps/abc1234/assets/main-abc12345.js.map',
    );
    expect(r2MapKey('abc1234', '/assets/worker.mjs')).toBe(
      'sourcemaps/abc1234/assets/worker.mjs.map',
    );
    expect(r2MapKey('../evil', '/assets/main.js')).toBeNull();
    expect(r2MapKey('a/b', '/assets/main.js')).toBeNull();
    expect(r2MapKey('abc\n123', '/assets/main.js')).toBeNull();
    expect(r2MapKey('', '/assets/main.js')).toBeNull();
    expect(r2MapKey('abc1234', '/assets/%2e%2e/secret.js')).toBeNull();
    expect(r2MapKey('abc1234', '/assets/style.css')).toBeNull();
  });

  it('createR2MapStore enforces LRU caching, negative-miss caching, maxMapBytes pre-read check, and error isolation', async () => {
    const mapJson = makeTestMap(
      [{ genLine: 0, genCol: 4, sourceIdx: 0, origLine: 12, origCol: 2 }],
      ['../../packages/render/src/pass.ts'],
    );
    const calls: string[] = [];
    let hugeBuffered = 0;
    const bucket = {
      async get(key: string) {
        calls.push(key);
        if (key === 'sourcemaps/b1/assets/main.js.map') {
          return {
            key,
            size: mapJson.length,
            async arrayBuffer() {
              return new TextEncoder().encode(mapJson).buffer;
            },
          };
        }
        if (key === 'sourcemaps/b1/assets/huge.js.map') {
          return {
            key,
            size: 32,
            async arrayBuffer() {
              hugeBuffered++;
              return new ArrayBuffer(32);
            },
          };
        }
        if (key === 'sourcemaps/b1/assets/boom.js.map') {
          throw new Error('R2 temporary outage');
        }
        return null;
      },
      async put() {
        return null;
      },
    };

    const store = createR2MapStore(bucket, 'b1', { maxEntries: 2, maxMapBytes: 1024 });
    expect((await store.get('/assets/main.js'))?.sources).toEqual(['packages/render/src/pass.ts']);
    // Cache hit avoids second bucket.get().
    expect(await store.get('/assets/main.js')).not.toBeNull();
    expect(calls).toEqual(['sourcemaps/b1/assets/main.js.map']);

    // Negative miss is cached too.
    expect(await store.get('/assets/missing.js')).toBeNull();
    expect(await store.get('/assets/missing.js')).toBeNull();
    expect(calls.filter((k) => k.includes('missing.js'))).toHaveLength(1);

    // Oversized object is rejected before calling arrayBuffer().
    const tinyCapStore = createR2MapStore(bucket, 'b1', { maxMapBytes: 16 });
    expect(await tinyCapStore.get('/assets/huge.js')).toBeNull();
    expect(hugeBuffered).toBe(0);

    // R2 errors isolate cleanly to null.
    expect(await store.get('/assets/boom.js')).toBeNull();
  });

  it('createCompositeMapStore prefers R2 when present and falls back to env.ASSETS on miss or unset bucket', async () => {
    const r2Map = makeTestMap(
      [{ genLine: 0, genCol: 0, sourceIdx: 0, origLine: 5, origCol: 1 }],
      ['../../apps/web/src/r2-source.ts'],
    );
    const assetMap = makeTestMap(
      [{ genLine: 0, genCol: 0, sourceIdx: 0, origLine: 9, origCol: 3 }],
      ['../../apps/web/src/assets-fallback.ts'],
    );
    const assets = {
      async fetch(req: Request) {
        if (new URL(req.url).pathname === '/__sourcemaps__/assets/fallback.js.map') {
          return new Response(assetMap, { status: 200 });
        }
        return new Response('missing', { status: 404 });
      },
    };
    const r2Bucket = {
      async get(key: string) {
        if (key === 'sourcemaps/b2/assets/r2only.js.map') {
          return {
            key,
            size: r2Map.length,
            async arrayBuffer() {
              return new TextEncoder().encode(r2Map).buffer;
            },
          };
        }
        return null;
      },
      async put() {
        return null;
      },
    };

    const withR2 = createCompositeMapStore({
      r2: r2Bucket,
      buildId: 'b2',
      assets,
      origin: 'https://arcward.app',
    });
    expect((await withR2.get('/assets/r2only.js'))?.sources).toEqual(['apps/web/src/r2-source.ts']);
    expect((await withR2.get('/assets/fallback.js'))?.sources).toEqual([
      'apps/web/src/assets-fallback.ts',
    ]);

    const withoutR2 = createCompositeMapStore({
      r2: null,
      buildId: 'b2',
      assets,
      origin: 'https://arcward.app',
    });
    expect((await withoutR2.get('/assets/fallback.js'))?.sources).toEqual([
      'apps/web/src/assets-fallback.ts',
    ]);
    expect(await withoutR2.get('/assets/r2only.js')).toBeNull();
  });
});

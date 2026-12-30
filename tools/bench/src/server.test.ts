import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './discover.ts';
import { benchFlagManifestPlugin } from './flag-manifest.ts';
import { type BenchServer, startBenchServer, startPrebundledBenchServer } from './server.ts';
import {
  BENCH_SURFACES_MANIFEST_CACHE,
  BENCH_SURFACES_TEXTURE_CACHE,
  resolveBenchSurfaceAsset,
} from './surfaces.ts';

// Real budget: 3_000 ms for ephemeral Vite dev-server boot/teardown; 10x guard (AGENTS.md rule 9, #5357).
const BENCH_SERVER_LIFECYCLE_BUDGET_MS = 3_000;
const BENCH_SERVER_LIFECYCLE_TIMEOUT_MS = BENCH_SERVER_LIFECYCLE_BUDGET_MS * 10;

// Real budget: 3_000 ms for /assets/surfaces/ HTTP checks + SPA fallback transform; 10x guard (AGENTS.md rule 9, #5357).
const BENCH_SURFACES_HTTP_BUDGET_MS = 3_000;
const BENCH_SURFACES_HTTP_TIMEOUT_MS = BENCH_SURFACES_HTTP_BUDGET_MS * 10;

// Real budget: 10_000 ms for one-shot Vite/Rolldown production bundle of `runner.html` + HTTP checks;
// fail only at 10x under shared-VM CPU/disk contention (AGENTS.md rule 9, #5357).
const PREBUNDLED_SERVER_BUDGET_MS = 10_000;
const PREBUNDLED_SERVER_TIMEOUT_MS = PREBUNDLED_SERVER_BUDGET_MS * 10;

describe('startBenchServer /assets/surfaces/ middleware (#733)', () => {
  let srv: BenchServer;

  beforeAll(async () => {
    const startedAt = Date.now();
    srv = await startBenchServer(REPO_ROOT);
    const elapsedMs = Date.now() - startedAt;
    console.info(
      `[bench/server] startBenchServer(REPO_ROOT): ${elapsedMs} ms (budget ${BENCH_SERVER_LIFECYCLE_BUDGET_MS} ms, 10x guard ${BENCH_SERVER_LIFECYCLE_TIMEOUT_MS} ms)`,
    );
  }, BENCH_SERVER_LIFECYCLE_TIMEOUT_MS);

  afterAll(async () => {
    await srv?.close();
  }, BENCH_SERVER_LIFECYCLE_TIMEOUT_MS);

  it(
    'serves /assets/surfaces/manifest.json and textures with valid MIME, cache, and isolation headers',
    async () => {
      const manifestRes = await fetch(`${srv.url}/assets/surfaces/manifest.json?v=1`);
      expect(manifestRes.status).toBe(200);
      expect(manifestRes.headers.get('content-type')).toContain('application/json');
      expect(manifestRes.headers.get('cache-control')).toBe(BENCH_SURFACES_MANIFEST_CACHE);
      expect(manifestRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(manifestRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(manifestRes.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      const json = (await manifestRes.json()) as { version?: number; surfaces?: unknown[] };
      expect(json.version).toBe(1);
      expect(Array.isArray(json.surfaces) && json.surfaces.length > 0).toBe(true);

      const ktxRes = await fetch(`${srv.url}/assets/surfaces/1k/bc/rock-layered.normal.ktx2`, {
        method: 'HEAD',
      });
      expect(ktxRes.status).toBe(200);
      expect(ktxRes.headers.get('content-type')).toBe('image/ktx2');
      expect(ktxRes.headers.get('cache-control')).toBe(BENCH_SURFACES_TEXTURE_CACHE);
      expect(Number(ktxRes.headers.get('content-length'))).toBeGreaterThan(0);

      const pngRes = await fetch(`${srv.url}/assets/surfaces/1k/fallback/rock-layered.normal.png`, {
        method: 'HEAD',
      });
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get('content-type')).toBe('image/png');
    },
    BENCH_SURFACES_HTTP_TIMEOUT_MS,
  );

  it(
    'rejects disallowed paths, traversal, and non-GET/HEAD methods cleanly instead of falling back to SPA HTML',
    async () => {
      const startedAt = Date.now();
      for (const bad of [
        '/assets/surfaces/',
        '/assets/surfaces/README.md',
        '/assets/surfaces/1k/bc/missing.ktx2',
      ]) {
        const res = await fetch(`${srv.url}${bad}`);
        expect(res.status, bad).toBe(404);
        expect(res.headers.get('content-type')).toContain('application/json');
      }

      // Use node:http directly so WHATWG fetch URL normalization does not rewrite `..` before the wire.
      for (const rawTraversal of [
        '/assets/surfaces/../package.json',
        '/assets/surfaces/%2e%2e/package.json',
      ]) {
        const target = new URL(srv.url);
        const { status, contentType } = await new Promise<{
          status: number | undefined;
          contentType: string | undefined;
        }>((resolve, reject) => {
          const req = httpGet(
            { hostname: target.hostname, port: target.port, path: rawTraversal },
            (res) => {
              res.resume();
              res.on('end', () => {
                resolve({ status: res.statusCode, contentType: res.headers['content-type'] });
              });
            },
          );
          req.on('error', reject);
        });
        expect(status, rawTraversal).toBe(404);
        expect(contentType, rawTraversal).toContain('application/json');
      }

      const postRes = await fetch(`${srv.url}/assets/surfaces/manifest.json`, { method: 'POST' });
      expect(postRes.status).toBe(405);
      expect(postRes.headers.get('allow')).toBe('GET, HEAD');

      // Non-surface `/r/` paths still receive SPA HTML with isolation headers.
      const spaRes = await fetch(`${srv.url}/r/amber-hollow?class=great`);
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('content-type')).toContain('text/html');
      expect(spaRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');

      // All 3 virtual flag-manifest modules resolve cleanly in Vite dev transform (#5701).
      for (const [id, token] of [
        ['virtual:arcward-flag-manifest', 'BOOT_FLAG_DESCRIPTORS'],
        ['virtual:arcward-default-flags-lazy', 'DEFAULT_APPLY_FLAGS'],
        ['virtual:arcward-optin-flags-lazy', 'OPTIN_LAZY_FLAGS'],
      ] as const) {
        const res = await fetch(`${srv.url}/@id/__x00__${id}`);
        expect(res.status, id).toBe(200);
        expect(res.headers.get('content-type'), id).toContain('javascript');
        const js = await res.text();
        expect(js, id).toContain(token);
      }

      const elapsedMs = Date.now() - startedAt;
      console.info(
        `[bench/server] HTTP surface rejection + SPA fallback suite: ${elapsedMs} ms (budget ${BENCH_SURFACES_HTTP_BUDGET_MS} ms, 10x guard ${BENCH_SURFACES_HTTP_TIMEOUT_MS} ms)`,
      );
    },
    BENCH_SURFACES_HTTP_TIMEOUT_MS,
  );

  it('rejects malformed URLs and backslash/NUL traversal in resolveBenchSurfaceAsset', () => {
    const realRoot = join(REPO_ROOT, 'assets/surfaces');
    expect(existsSync(join(realRoot, 'manifest.json'))).toBe(true);
    for (const bad of [
      '/',
      '/assets/surfaces/%ZZ',
      '/assets/surfaces/../package.json',
      '/assets/surfaces/%2e%2e/package.json',
      '/assets/surfaces/1k\\bc\\rock-layered.normal.ktx2',
      '/assets/surfaces/manifest.json%00.png',
      '/assets/surfaces/3k/bc/rock-layered.normal.ktx2',
    ]) {
      expect(resolveBenchSurfaceAsset(realRoot, bad), bad).toBeNull();
    }
  });
});

describe('startPrebundledBenchServer (#11886)', () => {
  it(
    'bundles runner.html once, serves immutable chunks + surfaces + models, and rejects invalid requests',
    async () => {
      const startedAt = Date.now();
      const srv = await startPrebundledBenchServer(REPO_ROOT, {
        tempPrefix: 'arcward-bench-test-',
      });
      const bundleElapsedMs = Date.now() - startedAt;
      try {
        const htmlRes = await fetch(`${srv.url}/src/bench/runner.html?bench=great-noon-walk`);
        expect(htmlRes.status).toBe(200);
        expect(htmlRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
        expect(htmlRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
        expect(htmlRes.headers.get('cross-origin-resource-policy')).toBe('same-origin');
        expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
        const html = await htmlRes.text();
        const scriptMatch = /src="(\/assets\/[^"]+\.js)"/.exec(html);
        expect(scriptMatch?.[1]).toBeTruthy();

        const jsRes = await fetch(`${srv.url}${scriptMatch?.[1] ?? ''}`);
        expect(jsRes.status).toBe(200);
        expect(jsRes.headers.get('cache-control')).toContain('immutable');
        expect(jsRes.headers.get('content-type')).toContain('javascript');

        const surfRes = await fetch(`${srv.url}/assets/surfaces/manifest.json`);
        expect(surfRes.status).toBe(200);

        const modelRes = await fetch(`${srv.url}/assets/models/manifest.json`);
        expect(modelRes.status).toBe(200);

        const postRes = await fetch(`${srv.url}/src/bench/runner.html`, { method: 'POST' });
        expect(postRes.status).toBe(405);
        expect(postRes.headers.get('allow')).toBe('GET, HEAD');

        const missingRes = await fetch(`${srv.url}/assets/models/README.md`);
        expect(missingRes.status).toBe(404);

        const totalElapsedMs = Date.now() - startedAt;
        console.info(
          `[bench/server] startPrebundledBenchServer + checks: ${totalElapsedMs} ms (bundle ${bundleElapsedMs} ms, budget ${PREBUNDLED_SERVER_BUDGET_MS} ms, 10x guard ${PREBUNDLED_SERVER_TIMEOUT_MS} ms)`,
        );
      } finally {
        await srv.close();
      }
    },
    PREBUNDLED_SERVER_TIMEOUT_MS,
  );

  it('throws cleanly without leaking temp dirs when runner.html is missing', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'bench-missing-runner-'));
    mkdirSync(join(tempRoot, 'apps', 'web'), { recursive: true });
    try {
      await expect(startPrebundledBenchServer(tempRoot)).rejects.toThrow(/Missing bench runner/);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('resolves and loads virtual:arcward-flag-hub-catalog in benchFlagManifestPlugin (#5779)', async () => {
    const plugin = benchFlagManifestPlugin(REPO_ROOT);
    const resolveId =
      typeof plugin.resolveId === 'function' ? plugin.resolveId : plugin.resolveId?.handler;
    const load = typeof plugin.load === 'function' ? plugin.load : plugin.load?.handler;
    const resolved = await resolveId?.call(
      {} as never,
      'virtual:arcward-flag-hub-catalog',
      undefined,
      { attributes: {}, isEntry: false, importerRawId: undefined, importerAttributes: {} },
    );
    expect(resolved).toBe('\0virtual:arcward-flag-hub-catalog');
    const source = await load?.call({} as never, String(resolved), {
      rawId: String(resolved),
      attributes: {},
    });
    expect(typeof source).toBe('string');
    expect(source).toContain('export const FLAG_HUB_CATALOG = [');
  });
});

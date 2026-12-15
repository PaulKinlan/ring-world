import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './discover.ts';
import {
  BENCH_MODELS_GLB_CACHE,
  BENCH_MODELS_MANIFEST_CACHE,
  resolveBenchModelAsset,
} from './models.ts';
import { type BenchServer, startBenchServer } from './server.ts';

// Real budget: 3_000 ms for ephemeral Vite dev-server boot/teardown; 10x guard (AGENTS.md rule 9, #5357).
const BENCH_SERVER_LIFECYCLE_BUDGET_MS = 3_000;
const BENCH_SERVER_LIFECYCLE_TIMEOUT_MS = BENCH_SERVER_LIFECYCLE_BUDGET_MS * 10;

// Real budget: 3_000 ms for /assets/models/ HTTP checks + SPA fallback transform; 10x guard (AGENTS.md rule 9, #5357).
const BENCH_MODELS_HTTP_BUDGET_MS = 3_000;
const BENCH_MODELS_HTTP_TIMEOUT_MS = BENCH_MODELS_HTTP_BUDGET_MS * 10;

// Real budget: 4_000 ms for temp-fixture Vite server boot + requests + clean teardown; 10x guard (AGENTS.md rule 9, #5357).
const BENCH_MODELS_TEMP_SERVER_BUDGET_MS = 4_000;
const BENCH_MODELS_TEMP_SERVER_TIMEOUT_MS = BENCH_MODELS_TEMP_SERVER_BUDGET_MS * 10;

describe('startBenchServer /assets/models/ middleware (#1928)', () => {
  let srv: BenchServer;

  beforeAll(async () => {
    const startedAt = Date.now();
    srv = await startBenchServer(REPO_ROOT);
    const elapsedMs = Date.now() - startedAt;
    console.info(
      `[bench/models] startBenchServer(REPO_ROOT): ${elapsedMs} ms (budget ${BENCH_SERVER_LIFECYCLE_BUDGET_MS} ms, 10x guard ${BENCH_SERVER_LIFECYCLE_TIMEOUT_MS} ms)`,
    );
  }, BENCH_SERVER_LIFECYCLE_TIMEOUT_MS);

  afterAll(async () => {
    await srv?.close();
  }, BENCH_SERVER_LIFECYCLE_TIMEOUT_MS);

  it(
    'serves /assets/models/manifest.json and hashed .glb files with valid MIME, cache, and isolation headers',
    async () => {
      const manifestRes = await fetch(`${srv.url}/assets/models/manifest.json?v=1`);
      expect(manifestRes.status).toBe(200);
      expect(manifestRes.headers.get('content-type')).toContain('application/json');
      expect(manifestRes.headers.get('cache-control')).toBe(BENCH_MODELS_MANIFEST_CACHE);
      expect(manifestRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(manifestRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(manifestRes.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      const json = (await manifestRes.json()) as {
        version?: number;
        models?: Array<{ id?: string; file?: string; bytes?: number }>;
      };
      expect(json.version).toBe(1);
      expect(Array.isArray(json.models) && json.models.length > 0).toBe(true);

      const first = json.models?.[0];
      if (!first?.file) throw new Error('expected first model entry with file');

      const glbHead = await fetch(`${srv.url}/assets/models/${first.file}`, { method: 'HEAD' });
      expect(glbHead.status).toBe(200);
      expect(glbHead.headers.get('content-type')).toBe('model/gltf-binary');
      expect(glbHead.headers.get('cache-control')).toBe(BENCH_MODELS_GLB_CACHE);
      expect(Number(glbHead.headers.get('content-length'))).toBeGreaterThan(0);

      const ruinEntry = json.models?.find((m) => m.id === 'ruin/arch-1');
      if (!ruinEntry?.file) throw new Error('expected ruin/arch-1 entry in manifest.json');
      const ruinFile = ruinEntry.file;
      const glbGet = await fetch(`${srv.url}/assets/models/${ruinFile}`);
      expect(glbGet.status).toBe(200);
      expect(glbGet.headers.get('content-type')).toBe('model/gltf-binary');
      const buf = new Uint8Array(await glbGet.arrayBuffer());
      expect(buf.byteLength).toBeGreaterThan(12);
      // glTF binary magic header "glTF" (0x46546C67 LE).
      expect(String.fromCharCode(buf[0] ?? 0, buf[1] ?? 0, buf[2] ?? 0, buf[3] ?? 0)).toBe('glTF');
    },
    BENCH_MODELS_HTTP_TIMEOUT_MS,
  );

  it(
    'rejects disallowed paths, docs, traversal, and non-GET/HEAD methods instead of SPA fallback',
    async () => {
      const startedAt = Date.now();
      for (const bad of [
        '/assets/models/',
        '/assets/models/README.md',
        '/assets/models/SOURCE.md',
        '/assets/models/ruin/missing.glb',
        '/assets/models/ruin/arch-1/arch-1.ba1f3346.glb.txt',
      ]) {
        const res = await fetch(`${srv.url}${bad}`);
        expect(res.status, bad).toBe(404);
        expect(res.headers.get('content-type')).toContain('application/json');
        expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      }

      for (const rawTraversal of [
        '/assets/models/../package.json',
        '/assets/models/%2e%2e/package.json',
        '/assets/models/ruin/../../package.json',
      ]) {
        const target = new URL(srv.url);
        const { status, contentType } = await new Promise<{
          status: number | undefined;
          contentType: string | undefined;
        }>((resolvePromise, rejectPromise) => {
          const req = httpGet(
            { hostname: target.hostname, port: target.port, path: rawTraversal },
            (res) => {
              res.resume();
              res.on('end', () => {
                resolvePromise({
                  status: res.statusCode,
                  contentType: res.headers['content-type'],
                });
              });
            },
          );
          req.on('error', rejectPromise);
        });
        expect(status, rawTraversal).toBe(404);
        expect(contentType, rawTraversal).toContain('application/json');
      }

      const postRes = await fetch(`${srv.url}/assets/models/manifest.json`, { method: 'POST' });
      expect(postRes.status).toBe(405);
      expect(postRes.headers.get('allow')).toBe('GET, HEAD');

      // Existing `/r/` SPA fallback stays unaffected with isolation headers.
      const spaRes = await fetch(`${srv.url}/r/kulnon-berosrus/ba-bil/-127.501,11.763?class=small`);
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('content-type')).toContain('text/html');
      expect(spaRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');

      const elapsedMs = Date.now() - startedAt;
      console.info(
        `[bench/models] HTTP rejection + SPA fallback suite: ${elapsedMs} ms (budget ${BENCH_MODELS_HTTP_BUDGET_MS} ms, 10x guard ${BENCH_MODELS_HTTP_TIMEOUT_MS} ms)`,
      );
    },
    BENCH_MODELS_HTTP_TIMEOUT_MS,
  );

  it('validates resolveBenchModelAsset allowlist, unhashed fallback caching, and traversal blocking', () => {
    const realRoot = join(REPO_ROOT, 'assets/models');
    expect(existsSync(join(realRoot, 'manifest.json'))).toBe(true);

    const hashed = resolveBenchModelAsset(
      realRoot,
      '/assets/models/craft/personal-ship/personal-ship.2e637171.glb?v=2#lod0',
    );
    expect(hashed?.contentType).toBe('model/gltf-binary');
    expect(hashed?.cacheControl).toBe(BENCH_MODELS_GLB_CACHE);

    const unhashed = resolveBenchModelAsset(realRoot, '/assets/models/ruin/arch.glb');
    expect(unhashed?.contentType).toBe('model/gltf-binary');
    expect(unhashed?.cacheControl).toBe(BENCH_MODELS_MANIFEST_CACHE);

    for (const bad of [
      '/',
      '/assets/models/',
      '/assets/models/%ZZ',
      '/assets/models/README.md',
      '/assets/models/craft/SOURCE.md',
      '/assets/models/../package.json',
      '/assets/models/%2e%2e/package.json',
      '/assets/models/ruin\\arch-1\\arch-1.ba1f3346.glb',
      '/assets/models/manifest.json%00.glb',
      '/assets/models/BadCase.glb',
    ]) {
      expect(resolveBenchModelAsset(realRoot, bad), bad).toBeNull();
    }
  });

  it(
    'rejects directory entries and tears down cleanly when startBenchServer closes',
    async () => {
      const startedAt = Date.now();
      const tempRoot = mkdtempSync(join(tmpdir(), 'bench-models-test-'));
      mkdirSync(join(tempRoot, 'apps', 'web'), { recursive: true });
      mkdirSync(join(tempRoot, 'assets', 'surfaces'), { recursive: true });
      mkdirSync(join(tempRoot, 'assets', 'models', 'ruin.glb'), { recursive: true });
      writeFileSync(join(tempRoot, 'assets', 'models', 'manifest.json'), '{"version":1}');
      let tempSrv: BenchServer | undefined;
      try {
        tempSrv = await startBenchServer(tempRoot);
        const manifestRes = await fetch(`${tempSrv.url}/assets/models/manifest.json`);
        expect(manifestRes.status).toBe(200);
        expect(await manifestRes.json()).toEqual({ version: 1 });

        const dirRes = await fetch(`${tempSrv.url}/assets/models/ruin.glb`);
        expect(dirRes.status).toBe(404);
        expect(dirRes.headers.get('content-type')).toContain('application/json');

        const closedUrl = tempSrv.url;
        await tempSrv.close();
        tempSrv = undefined;
        await expect(fetch(`${closedUrl}/assets/models/manifest.json`)).rejects.toThrow();
        const elapsedMs = Date.now() - startedAt;
        console.info(
          `[bench/models] temp startBenchServer + teardown: ${elapsedMs} ms (budget ${BENCH_MODELS_TEMP_SERVER_BUDGET_MS} ms, 10x guard ${BENCH_MODELS_TEMP_SERVER_TIMEOUT_MS} ms)`,
        );
      } finally {
        await tempSrv?.close();
        rmSync(tempRoot, { recursive: true, force: true });
      }
    },
    BENCH_MODELS_TEMP_SERVER_TIMEOUT_MS,
  );
});

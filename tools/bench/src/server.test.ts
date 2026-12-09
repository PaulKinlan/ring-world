import { existsSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './discover.ts';
import {
  BENCH_MODELS_GLB_CACHE,
  BENCH_MODELS_MANIFEST_CACHE,
  resolveBenchModelAsset,
} from './models.ts';
import { type BenchServer, startBenchServer } from './server.ts';
import {
  BENCH_SURFACES_MANIFEST_CACHE,
  BENCH_SURFACES_TEXTURE_CACHE,
  resolveBenchSurfaceAsset,
} from './surfaces.ts';

describe('startBenchServer /assets/surfaces/ middleware (#733)', () => {
  let srv: BenchServer;

  beforeAll(async () => {
    srv = await startBenchServer(REPO_ROOT);
  });

  afterAll(async () => {
    await srv?.close();
  });

  it('serves /assets/surfaces/manifest.json and textures with valid MIME, cache, and isolation headers', async () => {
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
  });

  it('rejects disallowed paths, traversal, and non-GET/HEAD methods cleanly instead of falling back to SPA HTML', async () => {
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
  });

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

describe('startBenchServer /assets/models/ middleware (#1928)', () => {
  let srv: BenchServer;

  beforeAll(async () => {
    srv = await startBenchServer(REPO_ROOT);
  });

  afterAll(async () => {
    await srv?.close();
  });

  it('serves /assets/models/manifest.json and hashed GLBs with valid MIME, cache, and isolation headers', async () => {
    const manifestRes = await fetch(`${srv.url}/assets/models/manifest.json?v=1`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('content-type')).toContain('application/json');
    expect(manifestRes.headers.get('cache-control')).toBe(BENCH_MODELS_MANIFEST_CACHE);
    expect(manifestRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(manifestRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(manifestRes.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    const json = (await manifestRes.json()) as {
      version?: number;
      models?: Array<{ id?: string; file?: string }>;
    };
    expect(json.version).toBe(1);
    expect(Array.isArray(json.models) && json.models.length > 0).toBe(true);

    const firstFile = json.models?.[0]?.file;
    expect(typeof firstFile === 'string' && firstFile.endsWith('.glb')).toBe(true);
    if (!firstFile) throw new Error('missing model file');

    const glbRes = await fetch(`${srv.url}/assets/models/${firstFile}`, { method: 'HEAD' });
    expect(glbRes.status).toBe(200);
    expect(glbRes.headers.get('content-type')).toBe('model/gltf-binary');
    expect(glbRes.headers.get('cache-control')).toBe(BENCH_MODELS_GLB_CACHE);
    expect(Number(glbRes.headers.get('content-length'))).toBeGreaterThan(0);
  });

  it('rejects disallowed paths, SOURCE/README docs, traversal, and non-GET/HEAD methods cleanly', async () => {
    for (const bad of [
      '/assets/models/',
      '/assets/models/README.md',
      '/assets/models/craft/personal-ship/SOURCE.md',
      '/assets/models/ruin/missing.12345678.glb',
    ]) {
      const res = await fetch(`${srv.url}${bad}`);
      expect(res.status, bad).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
    }

    for (const rawTraversal of [
      '/assets/models/../package.json',
      '/assets/models/%2e%2e/package.json',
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

    const postRes = await fetch(`${srv.url}/assets/models/manifest.json`, { method: 'POST' });
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');
  });

  it('rejects malformed URLs, backslashes, NUL bytes, and disallowed files in resolveBenchModelAsset', () => {
    const realRoot = join(REPO_ROOT, 'assets/models');
    expect(existsSync(join(realRoot, 'manifest.json'))).toBe(true);
    for (const bad of [
      '/',
      '/assets/models/%ZZ',
      '/assets/models/../package.json',
      '/assets/models/%2e%2e/package.json',
      '/assets/models/ruin\\tower-1\\tower-1.glb',
      '/assets/models/manifest.json%00.glb',
      '/assets/models/README.md',
      '/assets/models/craft/personal-ship/SOURCE.md',
    ]) {
      expect(resolveBenchModelAsset(realRoot, bad), bad).toBeNull();
    }
    const unhashed = resolveBenchModelAsset(realRoot, '/assets/models/ruin/test.glb');
    expect(unhashed?.contentType).toBe('model/gltf-binary');
    expect(unhashed?.cacheControl).toBe(BENCH_MODELS_MANIFEST_CACHE);
  });
});

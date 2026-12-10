import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { route } from '../router.ts';
import { startTestWorker, type TestWorker } from '../test/worker.ts';
import {
  BUILD_META_ASSET_PATH,
  GITHUB_COMMIT_BASE_URL,
  type HealthResponseBody,
  handleHealth,
  normalizeCommitSha,
} from './health.ts';

const SAMPLE_SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

function makeAssetsFetcher(jsonPayload: unknown | null, htmlFallback = false): Fetcher {
  return {
    async fetch(input: RequestInfo | URL) {
      const url =
        typeof input === 'string'
          ? new URL(input)
          : input instanceof URL
            ? input
            : new URL(input.url);
      if (url.pathname === BUILD_META_ASSET_PATH && jsonPayload !== null && !htmlFallback) {
        return new Response(JSON.stringify(jsonPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
      return new Response('<!doctype html><title>spa</title>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    },
  } as unknown as Fetcher;
}

describe('GET /health & GET /_/health — liveness and hosted commit metadata', () => {
  it('validates hex commit SHAs strictly and rejects injection', () => {
    expect(normalizeCommitSha(SAMPLE_SHA.toUpperCase())).toBe(SAMPLE_SHA);
    expect(normalizeCommitSha('9e6b4e07')).toBe('9e6b4e07');
    expect(normalizeCommitSha('short')).toBeNull();
    expect(normalizeCommitSha('../etc/passwd')).toBeNull();
    expect(normalizeCommitSha('zzzzzzzz')).toBeNull();
    expect(normalizeCommitSha(undefined)).toBeNull();
  });

  it('returns 200 JSON with Cache-Control: no-store and commit metadata from env or __build-meta.json', async () => {
    // 1. From explicit env var override
    const envWithSha = {
      ASSETS: makeAssetsFetcher(null, true),
      OBS_DB: {} as D1Database,
      ISOLATION_MODE: 'enforce',
      ENV: 'prod',
      WORKERS_CI_COMMIT_SHA: SAMPLE_SHA,
      BUILD_BRANCH: 'main',
      BUILD_BUILT_AT: '2026-12-10T04:15:00.000Z',
    } as Env;

    const resEnv = await route(new Request('https://arcward.app/health'), envWithSha);
    expect(resEnv.status).toBe(200);
    expect(resEnv.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(resEnv.headers.get('cache-control')).toBe('no-store');
    const bodyEnv = (await resEnv.json()) as HealthResponseBody;
    expect(bodyEnv).toEqual({
      ok: true,
      status: 'ok',
      env: 'prod',
      isolation: 'enforce',
      commit: SAMPLE_SHA,
      shortCommit: SAMPLE_SHA.slice(0, 8),
      commitUrl: `${GITHUB_COMMIT_BASE_URL}${SAMPLE_SHA}`,
      branch: 'main',
      builtAt: '2026-12-10T04:15:00.000Z',
    });

    // 2. From static /__build-meta.json asset when env vars are absent
    const envWithAsset = {
      ASSETS: makeAssetsFetcher({
        commit: SAMPLE_SHA,
        branch: 'main',
        builtAt: '2026-12-10T04:16:00.000Z',
      }),
      OBS_DB: {} as D1Database,
      ISOLATION_MODE: 'enforce',
      ENV: 'preview',
    } as Env;

    const resAsset = await route(new Request('https://arcward.app/health'), envWithAsset);
    expect(resAsset.status).toBe(200);
    const bodyAsset = (await resAsset.json()) as HealthResponseBody;
    expect(bodyAsset.commit).toBe(SAMPLE_SHA);
    expect(bodyAsset.shortCommit).toBe(SAMPLE_SHA.slice(0, 8));
    expect(bodyAsset.commitUrl).toBe(`${GITHUB_COMMIT_BASE_URL}${SAMPLE_SHA}`);
    expect(bodyAsset.builtAt).toBe('2026-12-10T04:16:00.000Z');

    // Direct public access to /__build-meta.json returns 404 JSON
    const blockedMeta = await route(
      new Request(`https://arcward.app${BUILD_META_ASSET_PATH}`),
      envWithAsset,
    );
    expect(blockedMeta.status).toBe(404);

    // 3. Gracefully ignores SPA HTML fallback when __build-meta.json does not exist
    const envHtmlFallback = {
      ASSETS: makeAssetsFetcher(null, true),
      OBS_DB: {} as D1Database,
      ISOLATION_MODE: 'enforce',
      ENV: 'dev',
    } as Env;
    const resFallback = await handleHealth(
      new Request('https://arcward.app/health'),
      envHtmlFallback,
    );
    expect(resFallback.status).toBe(200);
    const bodyFallback = (await resFallback.json()) as HealthResponseBody;
    expect(bodyFallback.ok).toBe(true);
    expect(bodyFallback.status).toBe('ok');
    expect(bodyFallback.commit).toBeNull();
    expect(bodyFallback.shortCommit).toBeNull();
    expect(bodyFallback.commitUrl).toBeNull();
  });

  it('supports HEAD /health, rejects POST with 405, and marks ?db=1 failure degraded (503)', async () => {
    const brokenDb = {
      prepare: () => ({
        first: async () => {
          throw new Error('D1_ERROR internal_secret');
        },
      }),
    } as unknown as D1Database;
    const env = {
      ASSETS: makeAssetsFetcher(null, true),
      OBS_DB: brokenDb,
      ISOLATION_MODE: 'enforce',
      ENV: 'prod',
      BUILD_COMMIT_SHA: SAMPLE_SHA,
    } as Env;

    const headRes = await route(new Request('https://arcward.app/health', { method: 'HEAD' }), env);
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('cache-control')).toBe('no-store');
    expect(headRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await headRes.text()).toBe('');

    // Empty/invalid BUILD_COMMIT_SHA falls through cleanly to WORKERS_CI_COMMIT_SHA, and malformed URLs return 400.
    const fallbackEnv = {
      ...env,
      BUILD_COMMIT_SHA: '',
      WORKERS_CI_COMMIT_SHA: SAMPLE_SHA,
    } as Env;
    const fallbackRes = await route(new Request('https://arcward.app/health'), fallbackEnv);
    expect(fallbackRes.status).toBe(200);
    expect(((await fallbackRes.json()) as HealthResponseBody).commit).toBe(SAMPLE_SHA);

    const badUrlRes = await route({ url: 'not-a-valid-url', method: 'GET' } as Request, env);
    expect(badUrlRes.status).toBe(400);

    // HEAD /r/* cancels the unread asset stream cleanly instead of leaking an open body.
    let headBodyCancelled = false;
    const cancelEnv = {
      ...env,
      ASSETS: {
        fetch: async () =>
          new Response(
            new ReadableStream({
              cancel() {
                headBodyCancelled = true;
              },
            }),
            { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          ),
      } as unknown as Fetcher,
    } as Env;
    const worldHead = await route(
      new Request('https://arcward.app/r/amber-hollow', { method: 'HEAD' }),
      cancelEnv,
    );
    expect(worldHead.status).toBe(200);
    expect(headBodyCancelled).toBe(true);

    const postRes = await route(new Request('https://arcward.app/health', { method: 'POST' }), env);
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');

    const degraded = await route(new Request('https://arcward.app/health?db=1'), env);
    expect(degraded.status).toBe(503);
    const body = (await degraded.json()) as HealthResponseBody;
    expect(body.ok).toBe(false);
    expect(body.status).toBe('degraded');
    expect(body.db).toBe('unavailable');
    expect(body.commit).toBe(SAMPLE_SHA);
  });

  it('writeBuildMeta writes __build-meta.json from CI env vars or git HEAD', async () => {
    const { writeBuildMeta } = (await import(
      new URL('../../scripts/build-for-deploy.mjs', import.meta.url).href
    )) as {
      writeBuildMeta: (
        distDir: string,
        opts?: { env?: Record<string, string>; builtAt?: string },
      ) => Record<string, unknown>;
    };
    const dir = mkdtempSync(join(tmpdir(), 'arcward-build-meta-'));
    try {
      const meta = writeBuildMeta(dir, {
        env: {
          WORKERS_CI_COMMIT_SHA: SAMPLE_SHA,
          WORKERS_CI_BRANCH: 'main',
        },
        builtAt: '2026-12-10T04:20:00.000Z',
      });
      expect(meta).toEqual({
        commit: SAMPLE_SHA,
        shortCommit: SAMPLE_SHA.slice(0, 8),
        commitUrl: `${GITHUB_COMMIT_BASE_URL}${SAMPLE_SHA}`,
        branch: 'main',
        builtAt: '2026-12-10T04:20:00.000Z',
      });
      const onDisk = JSON.parse(readFileSync(join(dir, '__build-meta.json'), 'utf8'));
      expect(onDisk).toEqual(meta);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('GET /health live workerd + D1 E2E', () => {
  let w: TestWorker;
  beforeAll(async () => {
    w = await startTestWorker({
      BUILD_COMMIT_SHA: SAMPLE_SHA,
      BUILD_BRANCH: 'main',
      BUILD_BUILT_AT: '2026-12-10T04:20:00.000Z',
    });
  });
  afterAll(async () => {
    await w?.dispose();
  });

  it('serves live GET /health, GET /health?db=1, HEAD /health, and GET /_/health in workerd', async () => {
    const res = await w.fetch('/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as HealthResponseBody;
    expect(body).toMatchObject({
      ok: true,
      status: 'ok',
      env: 'dev',
      commit: SAMPLE_SHA,
      shortCommit: SAMPLE_SHA.slice(0, 8),
      commitUrl: `${GITHUB_COMMIT_BASE_URL}${SAMPLE_SHA}`,
      branch: 'main',
      builtAt: '2026-12-10T04:20:00.000Z',
    });

    const dbRes = await w.fetch('/health?db=1');
    expect(dbRes.status).toBe(200);
    expect(await dbRes.json()).toMatchObject({
      ok: true,
      status: 'ok',
      db: 'ok',
      commit: SAMPLE_SHA,
    });

    const headRes = await w.fetch('/health', { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('cache-control')).toBe('no-store');
    await headRes.arrayBuffer();

    const postRes = await w.fetch('/health', { method: 'POST' });
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');
    await postRes.arrayBuffer();

    const hiddenMeta = await w.fetch(BUILD_META_ASSET_PATH);
    expect(hiddenMeta.status).toBe(404);
    await hiddenMeta.arrayBuffer();

    const legacyRes = await w.fetch('/_/health');
    expect(legacyRes.status).toBe(200);
    expect(await legacyRes.json()).toMatchObject({ ok: true, status: 'ok', commit: SAMPLE_SHA });
  });
});

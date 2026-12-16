// Pure-JS/TS edge Worker benchmark suite for `@arcward/collector` HTTP ingress:
// cold router dispatch, COOP/COEP/CSP headers, 103 Early Hints, signed Access JWT verification,
// and `/_/obs` payload validation + privacy scrubbing + D1 batch prep (10 / 100 / 500 events).
// Zero network, zero Wrangler/Miniflare daemon (`docs/tasks/bench-collector-edge-do-mcp.md`).
import type { ObsBatch, ObsRecord } from '@arcward/core';
import { createWorld, observeSurroundings } from '@arcward/sim';
import { expect, test } from 'vitest';
import {
  appendEarlyHintLinks,
  EARLY_HINTS_ASSET_PATH,
  parseEarlyHintManifest,
  resolveEarlyHintLinkValues,
} from './early-hints.ts';
import type { Env } from './env.ts';
import { securityHeaders, withHeaders } from './headers.ts';
import { clearAccessKeyCache, type Jwk, verifyAccessJwt } from './lib/access.ts';
import { RateLimiter } from './lib/rate-limit.ts';
import { checkBatch } from './lib/validate.ts';
import { sampleLocalGridFast } from './mcp/local-grid.ts';
import { renderTopoCard } from './mcp/topo-card.ts';
import { resolveRingRuntime } from './mcp/world-session.ts';
import { route } from './router.ts';
import { handleObs, insertStatement, planBatch } from './routes/obs.ts';

const WORKER_FREE_CPU_MS = 10;
const WORKER_STD_CPU_MS = 50;

function logScorecard(
  label: string,
  res: {
    readonly latency: {
      readonly p50: number;
      readonly p75: number;
      readonly p99: number;
    };
    readonly throughput: { readonly mean: number };
  },
): void {
  const { p50, p75, p99 } = res.latency;
  const ops = res.throughput.mean;
  const freeHeadroom = WORKER_FREE_CPU_MS / Math.max(p99, 1e-6);
  const stdHeadroom = WORKER_STD_CPU_MS / Math.max(p99, 1e-6);
  const flag = p99 > WORKER_FREE_CPU_MS ? ' [FLAG: >10ms ALGO_TS_FIRST]' : ' [OK]';
  console.log(
    `[collector:edge] ${label.padEnd(48)} p50=${p50.toFixed(3)}ms  p75=${p75.toFixed(3)}ms  p99=${p99.toFixed(3)}ms  ops=${ops.toFixed(0)}/s  headroom(10ms=${freeHeadroom.toFixed(1)}x, 50ms=${stdHeadroom.toFixed(1)}x)${flag}`,
  );
}

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Arcward</title>
  <meta property="og:title" content="Arcward" />
  <meta property="og:description" content="Procedural ring habitat" />
  <meta property="og:image" content="https://arcward.app/og/home.jpg" />
</head>
<body><div id="app"></div><script type="module" src="/assets/app-deadbeef9.js"></script></body>
</html>`;

const EARLY_HINTS_MANIFEST = {
  links: Array.from({ length: 12 }, (_, i) => ({
    href: `/assets/chunk-${i}-0123456789ab.${i === 0 ? 'css' : 'js'}`,
    rel: i === 0 ? 'preload' : 'modulepreload',
    as: i === 0 ? 'style' : 'script',
    crossorigin: i !== 0,
  })),
};

const EARLY_HINTS_JSON = JSON.stringify(EARLY_HINTS_MANIFEST);
const BUILD_META_JSON = JSON.stringify({ sha: 'abcdef123', builtAt: '2026-12-13T10:00:00Z' });

function createMockD1(): { db: D1Database; preparedCount: number; batchedCount: number } {
  const state = { preparedCount: 0, batchedCount: 0 };
  const makeStmt = (sql: string, params: unknown[]): D1PreparedStatement =>
    ({
      sql,
      params,
      bind(...next: unknown[]) {
        return makeStmt(sql, next);
      },
      async first() {
        return null;
      },
      async all() {
        return {
          results: [],
          success: true,
          meta: {
            changed_db: false,
            changes: 0,
            duration: 0,
            last_row_id: 0,
            rows_read: 0,
            rows_written: 0,
            size_after: 0,
          },
        };
      },
      async run() {
        return {
          results: [],
          success: true,
          meta: {
            changed_db: true,
            changes: 1,
            duration: 0,
            last_row_id: 1,
            rows_read: 0,
            rows_written: 1,
            size_after: 0,
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      state.preparedCount += 1;
      return makeStmt(sql, []);
    },
    async batch(stmts: readonly D1PreparedStatement[]) {
      state.batchedCount += stmts.length;
      return stmts.map(() => ({ results: [], success: true, meta: {} }));
    },
  } as unknown as D1Database;

  return {
    db,
    get preparedCount() {
      return state.preparedCount;
    },
    get batchedCount() {
      return state.batchedCount;
    },
  };
}

function createMockEnv(db: D1Database): Env {
  const assets = {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input);
      const url = new URL(req.url);
      if (url.pathname === EARLY_HINTS_ASSET_PATH) {
        return new Response(EARLY_HINTS_JSON, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/__build.json') {
        return new Response(BUILD_META_JSON, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname.startsWith('/og/')) {
        return new Response(null, {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      if (url.pathname.endsWith('.js')) {
        return new Response('export const ok = 1;\n', {
          status: 200,
          headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
        });
      }
      return new Response(SAMPLE_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    },
  } as unknown as Fetcher;

  const ae = {
    writeDataPoint() {
      // No-op in-memory Analytics Engine sink.
    },
  } as unknown as AnalyticsEngineDataset;

  return {
    ASSETS: assets,
    OBS_DB: db,
    OBS_AE: ae,
    ISOLATION_MODE: 'enforce',
    CSP_MODE: 'enforce',
    ENV: 'prod',
  };
}

function makeObsBatch(count: number): ObsBatch {
  const records: ObsRecord[] = [];
  for (let i = 0; i < count; i++) {
    const mod = i % 4;
    if (mod === 0) {
      records.push({ k: 'span', th: 'render', n: 'terrain.encode', t0: i * 16.6, d: 1.42 });
    } else if (mod === 1) {
      records.push({
        k: 'hist',
        th: 'render',
        n: 'frame.cpu_ms',
        t: i * 1000,
        count: 60,
        p50: 4.2,
        p95: 7.8,
        p99: 9.1,
        max: 11.3,
      });
    } else if (mod === 2) {
      records.push({ k: 'count', th: 'sim', n: 'chunks.streamed', t: i * 1000, v: 4 });
    } else {
      records.push({
        k: 'event',
        th: 'main',
        n: 'province.enter',
        t: i * 1000,
        d: { province: 'banded-reach', lod: 2, tile: i & 63 },
      });
    }
  }
  return {
    v: 1,
    ctx: {
      build: '2026.12.13-bench',
      gen: 'ring-v3',
      gpu: 'Apple M3 Pro (Metal 3)',
      quality: 'high',
      session: 'sess-edge-bench-001',
      address: 'amber-hollow@1200,45?class=open-ring',
    },
    records,
  };
}

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function createSignedAccessFixture(): Promise<{
  token: string;
  jwk: Jwk;
  config: { teamDomain: string; aud: string };
  now: number;
}> {
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const pubJwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as Jwk;
  const jwk: Jwk = { ...pubJwk, kid: 'bench-key-1', use: 'sig', alg: 'RS256' };
  const now = 1_765_620_000_000;
  const nowS = Math.floor(now / 1000);
  const header = b64url(
    new TextEncoder().encode(JSON.stringify({ alg: 'RS256', kid: 'bench-key-1' })),
  );
  const payload = b64url(
    new TextEncoder().encode(
      JSON.stringify({
        aud: ['arcward-admin-aud'],
        iss: 'https://arcward.cloudflareaccess.com',
        sub: 'user-bench-1',
        email: 'bench@arcward.app',
        iat: nowS - 60,
        nbf: nowS - 60,
        exp: nowS + 3600,
      }),
    ),
  );
  const signingInput = new TextEncoder().encode(`${header}.${payload}`);
  const sig = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, signingInput),
  );
  return {
    token: `${header}.${payload}.${b64url(sig)}`,
    jwk,
    config: { teamDomain: 'arcward.cloudflareaccess.com', aud: 'arcward-admin-aud' },
    now,
  };
}

let sink = 0;

test('collector edge-router: cold route dispatch (health, HTML+OG+EarlyHints, hashed asset)', async ({
  bench,
}) => {
  const mockD1 = createMockD1();
  const env = createMockEnv(mockD1.db);
  const healthReq = new Request('https://arcward.app/_/health');
  const homeReq = new Request('https://arcward.app/', {
    headers: { Accept: 'text/html' },
  });
  const worldReq = new Request('https://arcward.app/r/amber-hollow@1200,45', {
    headers: { Accept: 'text/html' },
  });
  const assetReq = new Request('https://arcward.app/assets/app-deadbeef9.js');

  const rHealth = await bench('route GET /_/health', async () => {
    const res = await route(healthReq, env);
    sink += res.status;
  }).run({ time: 200 });
  logScorecard('route GET /_/health', rHealth);

  const rAsset = await bench('route GET /assets/app-deadbeef9.js', async () => {
    const res = await route(assetReq, env);
    sink += res.status;
  }).run({ time: 200 });
  logScorecard('route GET /assets/app-deadbeef9.js', rAsset);

  const rHome = await bench('route GET / (HTML + OG + 103 Early Hints)', async () => {
    const res = await route(homeReq, env);
    sink += res.status;
  }).run({ time: 250 });
  logScorecard('route GET / (HTML + OG + Early Hints)', rHome);

  const rWorld = await bench('route GET /r/<address> (HTML + OG + Early Hints)', async () => {
    const res = await route(worldReq, env);
    sink += res.status;
  }).run({ time: 250 });
  logScorecard('route GET /r/<address> (HTML + OG + Hints)', rWorld);

  expect(sink).toBeGreaterThan(0);
});

test('collector headers & 103 Early Hints stamping', async ({ bench }) => {
  const mockD1 = createMockD1();
  const env = createMockEnv(mockD1.db);
  const docReq = new Request('https://arcward.app/', {
    headers: { Cookie: 'arcward_telemetry=on', Accept: 'text/html' },
  });
  const jsReq = new Request('https://arcward.app/assets/worldgen-0123456789ab.js');
  const hints = await resolveEarlyHintLinkValues(docReq, env);

  const rSec = await bench('securityHeaders (enforce)', () => {
    const hdrs = securityHeaders({
      origin: 'https://arcward.app',
      mode: 'enforce',
      optedOut: false,
    });
    sink += hdrs.length;
  }).run({ time: 200 });
  logScorecard('securityHeaders (enforce)', rSec);

  const rDoc = await bench('withHeaders HTML (COOP/COEP/CSP)', () => {
    const res = withHeaders(
      new Response(SAMPLE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      docReq,
      env,
    );
    sink += res.status;
  }).run({ time: 200 });
  logScorecard('withHeaders HTML (COOP/COEP/CSP)', rDoc);

  const rJs = await bench('withHeaders hashed JS (+Use-As-Dictionary)', () => {
    const res = withHeaders(
      new Response('export const x=1;', {
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      }),
      jsReq,
      env,
    );
    sink += res.status;
  }).run({ time: 200 });
  logScorecard('withHeaders hashed JS (+Use-As-Dictionary)', rJs);

  const rHints = await bench('103 Early Hints parse(12) + appendLinks', () => {
    const parsed = parseEarlyHintManifest(EARLY_HINTS_MANIFEST);
    const out = appendEarlyHintLinks(new Response(SAMPLE_HTML), parsed.length ? parsed : hints);
    sink += out.status;
  }).run({ time: 200 });
  logScorecard('103 Early Hints parse(12) + appendLinks', rHints);

  expect(hints.length).toBe(12);
});

test('collector signed Access JWT RS256 verification (warm JWKS cache)', async ({ bench }) => {
  clearAccessKeyCache();
  const fx = await createSignedAccessFixture();
  const fetchKeys = async () => [fx.jwk];

  // Warm the JWKS key cache (isolate steady state).
  const first = await verifyAccessJwt(fx.token, fx.config, { now: fx.now, fetchKeys });
  expect(first.email).toBe('bench@arcward.app');

  const rJwt = await bench('verifyAccessJwt RS256 (warm JWKS)', async () => {
    const id = await verifyAccessJwt(fx.token, fx.config, { now: fx.now, fetchKeys });
    sink += id.sub.length;
  }).run({ time: 250 });
  logScorecard('verifyAccessJwt RS256 (warm JWKS)', rJwt);

  clearAccessKeyCache();
});

test('collector /_/obs validation, scrubbing, and D1 batch prep (10 / 100 / 500 events)', async ({
  bench,
}) => {
  const mockD1 = createMockD1();
  const env = createMockEnv(mockD1.db);

  for (const count of [10, 100, 500] as const) {
    const batch = makeObsBatch(count);
    const bodyText = JSON.stringify(batch);
    expect(Buffer.byteLength(bodyText, 'utf8')).toBeLessThanOrEqual(65_536);

    const rPlan = await bench(`/_/obs checkBatch+planBatch+D1prep (${count})`, async () => {
      const checked = checkBatch(JSON.parse(bodyText));
      if (!checked.ok) throw new Error(checked.error);
      const plan = await planBatch(checked.value, 'prod', 1_765_620_000_000);
      const stmts = plan.rows.map((row) => insertStatement(mockD1.db, row));
      await mockD1.db.batch(stmts);
      sink += stmts.length + plan.analytics.length;
    }).run({ time: 250 });
    logScorecard(`/_/obs validate+scrub+D1 prep (${count} events)`, rPlan);
  }

  // End-to-end handleObs HTTP handler on a 100-event batch with generous limiter.
  const batch100Json = JSON.stringify(makeObsBatch(100));
  const idLimiter = new RateLimiter(1_000_000, 1_000_000);
  const ipLimiter = new RateLimiter(1_000_000, 1_000_000);
  const rHandle = await bench('handleObs HTTP end-to-end (100 events)', async () => {
    const req = new Request('https://arcward.app/_/obs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
      body: batch100Json,
    });
    const res = await handleObs(req, env, { idLimiter, ipLimiter, now: () => 1_765_620_000_000 });
    sink += res.status;
  }).run({ time: 250 });
  logScorecard('handleObs HTTP end-to-end (100 events)', rHandle);

  expect(mockD1.batchedCount).toBeGreaterThan(0);
});

test('collector MCP local-grid (17x17) & topo-card horizon (111-pt) terrain batch', async ({
  bench,
}) => {
  const runtime = resolveRingRuntime('amber-hollow');
  if (!runtime) throw new Error('Missing amber-hollow runtime');
  const oceanWorld = createWorld(['no-sim-water']);
  oceanWorld.ring = runtime.spec;
  oceanWorld.view.pos = { ts0: 12, s: 48, u: 120, h: 85 };
  oceanWorld.view.yaw = 0;

  const rOcean = await bench('MCP sampleLocalGridFast (17x17, ocean)', () => {
    const g = sampleLocalGridFast(oceanWorld, {
      size: 17,
      stepM: 32,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
    });
    sink += g.elevDeltaDm.length;
  }).run({ time: 250 });
  logScorecard('MCP sampleLocalGridFast (17x17, ocean)', rOcean);

  const world = createWorld(['no-sim-water']);
  world.ring = runtime.spec;
  world.view.pos = { ts0: 176_103, s: 32, u: 1_250, h: 20.6 };
  world.view.yaw = 1.92;
  const obs = observeSurroundings(world, {
    ctx: runtime.ctx,
    ground: runtime.ground,
    water: null,
  });

  const rGrid = await bench('MCP sampleLocalGridFast (17x17, river valley)', () => {
    const g = sampleLocalGridFast(world, {
      size: 17,
      stepM: 32,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
    });
    sink += g.elevDeltaDm.length;
  }).run({ time: 250 });
  logScorecard('MCP sampleLocalGridFast (17x17, river valley)', rGrid);

  const rHorizon = await bench('MCP renderTopoCard(horizon, 111-pt)', () => {
    const card = renderTopoCard(world, {
      view: 'horizon',
      ctx: runtime.ctx,
      ground: runtime.ground,
      pose: obs.pose,
      radar: obs.radar,
    });
    sink += card.svg.length;
  }).run({ time: 250 });
  logScorecard('MCP renderTopoCard(horizon, 111-pt)', rHorizon);

  expect(sink).toBeGreaterThan(0);
});

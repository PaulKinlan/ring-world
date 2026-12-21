// End-to-end: the real Worker in the local Workers runtime with a local D1 database.
import http from 'node:http';
import { dayOf, formatAddress, ringOfTheDay } from '@arcward/address';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testSession } from './identity/fixtures.ts';
import { aliasEntityId } from './mcp/id-alias.ts';
import { decodePosePacket, encodePosePacket, POSE_PACKET_BYTES } from './presence-do/codec.ts';
import {
  batch,
  coepViolation,
  coopViolation,
  crash,
  deprecation,
  intervention,
} from './test/samples.ts';
import { startTestWorker, type TestWorker } from './test/worker.ts';

const REQUIRED = [
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'reporting-endpoints',
  'document-policy',
  'permissions-policy',
];

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker();
});
afterAll(async () => {
  await w?.dispose();
});

const reportsPost = (body: unknown, headers: Record<string, string> = {}) =>
  w.fetch('/_/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/reports+json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const obsPost = (body: unknown, headers: Record<string, string> = {}) =>
  w.fetch('/_/obs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

it('sidekick build and warm require the flag, signed owner and optional provider secret', async () => {
  const { human } = await testSession(w);
  const post = (url: string, headers = {}) =>
    w.fetch(url, {
      method: 'POST',
      headers: { Origin: w.url.origin, 'Content-Type': 'application/json', ...headers },
      body: '{}',
    });
  await Promise.all(
    ['/_/sidekick/build', '/_/sidekick/build/warm'].map(async (path) => {
      const enabled = `${path}?flags=sidekick,sidekick-build`;
      const [disabled, anonymous, signed] = await Promise.all([
        post(path),
        post(enabled),
        post(enabled, human),
      ]);
      expect(disabled.status, path).toBe(404);
      expect(anonymous.status, path).toBe(401);
      expect(signed.status, path).toBe(503);
      expect(await signed.json()).toEqual({ error: 'unavailable' });
    }),
  );
});

it('keeps blueprint files and metadata private across Worker requests', async () => {
  const [{ human }, other] = await Promise.all([testSession(w), testSession(w)]);
  const flags = '?flags=sidekick,sidekick-build';
  const list = `/_/blueprints${flags}`;
  const file = `/_/blueprints/home${flags}`;
  const house = {
    v: 1,
    footprintM: [2, 2],
    parts: [{ kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 1 }],
    tags: ['home'],
  };
  const [disabled, anonymous, saved] = await Promise.all([
    w.fetch('/_/blueprints', { headers: human }),
    w.fetch(list),
    w.fetch(file, {
      method: 'PUT',
      headers: { ...human, Origin: w.url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(house),
    }),
  ]);
  expect(disabled.status).toBe(404);
  expect(anonymous.status).toBe(401);
  expect(saved.status).toBe(204);
  const [metadata, denied, loaded] = await Promise.all([
    w.fetch(list, { headers: human }),
    w.fetch(file, { headers: other.human }),
    w.fetch(file, { headers: human }),
  ]);
  expect(await metadata.json()).toMatchObject({
    blueprints: [{ id: 'home', tags: house.tags, partCount: 1 }],
  });
  expect(denied.status).toBe(404);
  expect(loaded.headers.get('Cache-Control')).toBe('no-store');
  expect(await loaded.json()).toEqual(house);
  expect((await w.fetch(file, { method: 'DELETE', headers: human })).status).toBe(204);
  expect(await (await w.fetch(list, { headers: human })).json()).toEqual({ blueprints: [] });
});

describe('headers on every response', () => {
  it.each([
    ['/', 200],
    ['/health', 200],
    ['/r/anything/deep', 200],
    ['/w/kestrel', 200],
    ['/day/2026-12-11', 200],
    ['/_/health', 200],
    ['/_/nope', 404],
  ])('%s', async (path, status) => {
    const res = await w.fetch(path);
    await res.arrayBuffer();
    expect(res.status).toBe(status);
    for (const h of REQUIRED) expect(res.headers.get(h), h).toBeTruthy();
    expect(res.headers.get('reporting-endpoints')).toMatch(
      /^default="http:\/\/127\.0\.0\.1:\d+\/_\/reports"$/,
    );
  });

  it('serves static /app.js directly without document COOP/Reporting-Endpoints and blocks /__early-hints.json', async () => {
    const appRes = await w.fetch('/app.js');
    await appRes.arrayBuffer();
    expect(appRes.status).toBe(200);
    expect(appRes.headers.get('cross-origin-opener-policy')).toBeNull();

    const hintsRes = await w.fetch('/__early-hints.json');
    expect(hintsRes.status).toBe(404);
    expect(hintsRes.headers.get('content-type')).toContain('application/json');
    await hintsRes.arrayBuffer();
  });

  it('serves index.html for /, /r/, and /w/ addresses with origin-resolved OG tags', async () => {
    const ringHtml = await (await w.fetch('/r/anything/deep')).text();
    expect(ringHtml.startsWith('<!doctype html>')).toBe(true);
    expect(ringHtml).toContain('<title>Tuned Ring · Arcward</title>');
    expect(ringHtml).toContain('<meta property="og:title" content="Tuned Ring · Arcward">');
    expect(ringHtml).not.toContain('content="anything');

    const rootRes = await w.fetch('/');
    expect(rootRes.status).toBe(200);
    const rootHtml = await rootRes.text();
    expect(rootHtml).toContain(
      '<title>Arcward — Explore Procedural Orbital Rings in WebGPU</title>',
    );
    expect(rootHtml).toContain('<meta name="description" content="');
    expect(rootHtml).toContain(
      '<meta property="og:image" content="http://arcward.app/og/home.jpg">',
    );
    expect(rootHtml).toContain('<meta property="og:image:type" content="image/jpeg">');
    expect(rootHtml).toContain('<meta name="twitter:image:alt"');

    const rootHead = await w.fetch('/', { method: 'HEAD' });
    expect(rootHead.status).toBe(200);
    expect(rootHead.headers.get('content-type')).toContain('text/html');
    expect(rootHead.headers.get('etag')).toBeNull();
    expect((await rootHead.arrayBuffer()).byteLength).toBe(0);
  });

  it('serves world links with commas directly without redirecting', async () => {
    for (const path of [
      '/r/amber-hollow/tavu-mirel/1,2',
      '/r/amber-hollow/tavu-mirel/1,2?class=orbital',
      '/w/amber-hollow/1,2',
    ]) {
      const res = await w.fetch(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('location'), path).toBeNull();
      const html = await res.text();
      expect(html.startsWith('<!doctype html>'), path).toBe(true);
      expect(html, path).toContain('property="og:image"');
      expect(res.headers.get('cross-origin-resource-policy'), path).toBe('same-origin');
    }

    for (const method of ['POST', 'PUT', 'DELETE']) {
      for (const path of ['/r/amber-hollow', '/w/amber-hollow']) {
        const res = await w.fetch(path, { method });
        await res.arrayBuffer();
        expect(res.status, `${method} ${path}`).toBe(405);
        expect(res.headers.get('allow'), `${method} ${path}`).toBe('GET, HEAD');
        expect(res.headers.get('cache-control'), `${method} ${path}`).toBe('no-store');
        for (const h of REQUIRED) expect(res.headers.get(h), `${method} ${path} ${h}`).toBeTruthy();
      }
    }
  });

  it('returns 404 for public source map and /__sourcemaps__ paths', async () => {
    for (const path of [
      '/app.js.map',
      '/assets/main-11aa22bb.js.map',
      '/__sourcemaps__/app.js.map',
      '/__sourcemaps__',
      '/%5F%5Fsourcemaps%5F%5F/assets/main.js.map',
    ]) {
      const res = await w.fetch(path);
      await res.arrayBuffer();
      expect(res.status, path).toBe(404);
      for (const h of REQUIRED) expect(res.headers.get(h), `${path} ${h}`).toBeTruthy();
    }
  });

  it('serves /assets/surfaces/ textures with MIME + immutable cache headers and 404s missing assets (#569)', async () => {
    const manifest = await w.fetch('/assets/surfaces/manifest.json');
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get('content-type')).toMatch(/^application\/json/);
    expect(manifest.headers.get('cache-control')).toContain('max-age=300');
    expect(manifest.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(manifest.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(manifest.headers.get('x-content-type-options')).toBe('nosniff');
    expect(manifest.headers.get('vary')).toBeNull();
    expect(manifest.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(manifest.headers.get('reporting-endpoints')).toBeNull();
    expect(manifest.headers.get('document-policy')).toBeNull();
    expect(await manifest.json()).toEqual({ version: 1 });

    const ktx = await w.fetch('/assets/surfaces/1k/bc/rock-layered.normal.ktx2');
    expect(ktx.status).toBe(200);
    expect(ktx.headers.get('content-type')).toBe('image/ktx2');
    expect(ktx.headers.get('cache-control')).toContain('immutable');
    expect(ktx.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(ktx.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(ktx.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ktx.headers.get('vary')).toBeNull();
    expect(ktx.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(Array.from(new Uint8Array(await ktx.arrayBuffer()).slice(0, 4))).toEqual([
      0xab, 0x4b, 0x54, 0x58,
    ]);

    // Missing surface asset must return 404 JSON rather than SPA index.html fallback.
    const missing = await w.fetch('/assets/surfaces/1k/bc/missing.normal.ktx2');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toMatch(/^application\/json/);
    for (const h of REQUIRED) expect(missing.headers.get(h), h).toBeTruthy();
    await missing.arrayBuffer();

    const postRes = await w.fetch('/assets/surfaces/manifest.json', { method: 'POST' });
    expect(postRes.status).toBe(405);
    await postRes.arrayBuffer();
  });

  it('serves /assets/models/ manifest and GLBs with MIME + immutable cache headers and 404s missing/docs (#1416)', async () => {
    const manifest = await w.fetch('/assets/models/manifest.json');
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get('content-type')).toMatch(/^application\/json/);
    expect(manifest.headers.get('cache-control')).toContain('max-age=300');
    expect(manifest.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(manifest.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(manifest.headers.get('x-content-type-options')).toBe('nosniff');
    expect(manifest.headers.get('vary')).toBeNull();
    expect(manifest.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(await manifest.json()).toEqual({ version: 1, models: [] });

    const glb = await w.fetch('/assets/models/ruins/plinth-1.deadbeef.glb');
    expect(glb.status).toBe(200);
    expect(glb.headers.get('content-type')).toBe('model/gltf-binary');
    expect(glb.headers.get('cache-control')).toContain('immutable');
    expect(glb.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(glb.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(glb.headers.get('x-content-type-options')).toBe('nosniff');
    expect(glb.headers.get('vary')).toBeNull();
    expect(glb.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(Array.from(new Uint8Array(await glb.arrayBuffer()).slice(0, 4))).toEqual([
      0x67, 0x6c, 0x54, 0x46,
    ]);

    // Missing GLB and non-runtime docs must return 404 JSON rather than SPA index.html.
    for (const bad of ['/assets/models/ruins/missing.12345678.glb', '/assets/models/README.md']) {
      const res = await w.fetch(bad);
      expect(res.status, bad).toBe(404);
      expect(res.headers.get('content-type'), bad).toMatch(/^application\/json/);
      for (const h of REQUIRED) expect(res.headers.get(h), `${bad} ${h}`).toBeTruthy();
      await res.arrayBuffer();
    }

    const postRes = await w.fetch('/assets/models/manifest.json', { method: 'POST' });
    expect(postRes.status).toBe(405);
    await postRes.arrayBuffer();
  });

  it('serves hashed Vite assets as immutable without Vary: Cookie, /sw.js as no-cache, and HTML as no-cache', async () => {
    for (const path of ['/assets/main-Ab12Cd34.js', '/assets/style-Ef56_Gh8.css']) {
      const res = await w.fetch(path, { headers: { Cookie: 'arcward_telemetry=off' } });
      await res.arrayBuffer();
      expect(res.status, path).toBe(200);
      expect(res.headers.get('cache-control'), path).toBe('public, max-age=31536000, immutable');
      expect(res.headers.get('cross-origin-embedder-policy'), path).toBe('require-corp');
      expect(res.headers.get('cross-origin-resource-policy'), path).toBe('same-origin');
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(res.headers.get('vary'), path).toBeNull();
      expect(res.headers.get('cross-origin-opener-policy'), path).toBeNull();
      expect(res.headers.get('reporting-endpoints'), path).toBeNull();
      expect(res.headers.get('document-policy'), path).toBeNull();
      expect(res.headers.get('permissions-policy'), path).toBeNull();
    }

    // Missing hashed Vite chunk must 404 JSON instead of serving SPA index.html.
    const missingChunk = await w.fetch('/assets/missing-12345678.js');
    expect(missingChunk.status).toBe(404);
    expect(missingChunk.headers.get('content-type')).toMatch(/^application\/json/);
    await missingChunk.arrayBuffer();

    const sw = await w.fetch('/sw.js');
    await sw.arrayBuffer();
    expect(sw.status).toBe(200);
    expect(sw.headers.get('cache-control')).toBe('no-cache');
    expect(sw.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(sw.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(sw.headers.get('x-content-type-options')).toBe('nosniff');
    expect(sw.headers.get('vary')).toBeNull();
    expect(sw.headers.get('cross-origin-opener-policy')).toBeNull();

    const swPost = await w.fetch('/sw.js', { method: 'POST' });
    expect(swPost.status).toBe(405);
    await swPost.arrayBuffer();

    for (const staticPath of ['/icon.svg', '/manifest.webmanifest']) {
      const res = await w.fetch(staticPath);
      await res.arrayBuffer();
      expect(res.status, staticPath).toBe(200);
      expect(res.headers.get('cross-origin-embedder-policy'), staticPath).toBe('require-corp');
      expect(res.headers.get('cross-origin-resource-policy'), staticPath).toBe('same-origin');
      expect(res.headers.get('x-content-type-options'), staticPath).toBe('nosniff');
      expect(res.headers.get('vary'), staticPath).toBeNull();
    }

    const documents = await Promise.all(
      ['/', '/r/amber-hollow', '/w/kestrel'].map(async (docPath) => {
        const res = await w.fetch(docPath);
        await res.arrayBuffer();
        return { docPath, res };
      }),
    );
    for (const { docPath, res } of documents) {
      expect(res.status, docPath).toBe(200);
      if (docPath.startsWith('/w/')) {
        expect(res.headers.get('cache-control'), docPath).toBe('private, no-store, no-transform');
        expect(res.headers.get('set-cookie')).toMatch(/^arcward_id=p_[0-9a-f]{32}\./);
      } else {
        expect(res.headers.get('cache-control'), docPath).toBe('no-cache, no-transform');
        expect(res.headers.has('set-cookie')).toBe(false);
      }
      expect(res.headers.get('vary'), docPath).toContain('Cookie');
      expect(res.headers.get('link'), docPath).toContain(
        '</assets/main-Ab12Cd34.js>; rel=modulepreload; as=script; crossorigin',
      );
      for (const h of REQUIRED) expect(res.headers.get(h), `${docPath} ${h}`).toBeTruthy();
    }

    const mainAsset = await w.fetch('/assets/main-Ab12Cd34.js');
    await mainAsset.arrayBuffer();
    expect(mainAsset.headers.get('use-as-dictionary')).toBe(
      'match="/assets/main-*.js", match-dest=("script" "worker")',
    );
  });

  it('leaves out reporting headers for the opt-out cookie and for GPC', async () => {
    const optOuts: Record<string, string>[] = [
      { Cookie: 'arcward_telemetry=off' },
      { 'Sec-GPC': '1' },
    ];
    for (const headers of optOuts) {
      const res = await w.fetch('/', { headers });
      await res.arrayBuffer();
      expect(res.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(res.headers.get('permissions-policy')).toContain('compute-pressure=(self)');
      expect(res.headers.get('reporting-endpoints')).toBeNull();
      expect(res.headers.get('document-policy')).toBeNull();
    }
  });
});

describe('POST /_/reports', () => {
  it('stores crash, deprecation, intervention, COEP and COOP reports', async () => {
    const res = await reportsPost([deprecation, intervention, crash, coepViolation, coopViolation]);
    expect(res.status).toBe(204);
    const rows = w.query<{
      type: string;
      url: string;
      user_agent_class: string;
      body_json: string;
    }>('SELECT type, url, user_agent_class, body_json FROM reports ORDER BY type');
    expect(rows.map((r) => r.type)).toEqual([
      'coep',
      'coop',
      'crash',
      'deprecation',
      'intervention',
    ]);
    for (const r of rows) expect(r.user_agent_class).toBe('Chrome 143');
    const dep = rows.find((r) => r.type === 'deprecation');
    expect(dep?.url).toBe('https://arcward.test/r/Pauls%20Ring/s3');
    expect(JSON.parse(dep?.body_json ?? '{}').sourceFile).toBe(
      'https://arcward.test/assets/main-3f9a1c2b.js',
    );
    const coep = rows.find((r) => r.type === 'coep');
    expect(coep?.body_json).not.toContain('secret');
    const crashRow = rows.find((r) => r.type === 'crash');
    expect(crashRow?.body_json).toContain('unresponsive');
  });

  it('scrubs nested report strings and unparseable URL fields', async () => {
    const res = await reportsPost([
      {
        ...intervention,
        type: 'nested-test',
        body: {
          sourceFile: '/assets/app.js?token=secret',
          detail: {
            message: 'mail me@example.com',
            frames: ['at f (https://h/r/amber-hollow?t=0.5&token=secret:1:2)'],
          },
        },
      },
    ]);
    expect(res.status).toBe(204);
    const [row] = w.query<{ body_json: string }>(
      "SELECT body_json FROM reports WHERE type = 'nested-test'",
    );
    expect(row?.body_json).not.toMatch(/secret|me@example\.com/);
    expect(row?.body_json).toContain('https://h/r/amber-hollow?t=0.5:1:2');
  });

  it('rejects malformed, wrongly typed and oversized deliveries', async () => {
    expect((await reportsPost('{not json')).status).toBe(400);
    expect((await reportsPost({ type: 'crash' })).status).toBe(400);
    expect((await reportsPost([deprecation], { 'Content-Type': 'text/plain' })).status).toBe(415);
    const big = [{ ...deprecation, body: { message: 'x'.repeat(70_000) } }];
    expect((await reportsPost(big)).status).toBe(413);
  });

  it('drops reports that carry the opt-out cookie', async () => {
    const before = w.query<{ n: number }>('SELECT count(*) AS n FROM reports')[0]?.n;
    const res = await reportsPost([crash], { Cookie: 'arcward_telemetry=off' });
    expect(res.status).toBe(204);
    expect(w.query<{ n: number }>('SELECT count(*) AS n FROM reports')[0]?.n).toBe(before);
  });
});

describe('POST /_/obs', () => {
  it('stores every record kind in dev', async () => {
    const res = await obsPost(
      batch([
        { k: 'span', n: 'frame', th: 'render', t0: 10, d: 4 },
        {
          k: 'hist',
          n: 'frame',
          th: 'render',
          t: 5000,
          count: 300,
          p50: 8,
          p95: 12,
          p99: 20,
          max: 31,
        },
        { k: 'count', n: 'chunks', th: 'gen0', t: 5000, v: 12 },
        { k: 'event', n: 'first-frame', th: 'main', t: 900, d: { ms: 900 } },
      ]),
    );
    expect(res.status).toBe(204);
    expect(w.query('SELECT name, dur FROM spans')).toEqual([{ name: 'frame', dur: 4 }]);
    expect(w.query('SELECT name, p95 FROM hists')).toEqual([{ name: 'frame', p95: 12 }]);
    expect(w.query('SELECT name, value FROM counts')).toEqual([{ name: 'chunks', value: 12 }]);
    expect(w.query('SELECT name, data_json FROM events')).toEqual([
      { name: 'first-frame', data_json: '{"ms":900}' },
    ]);
  });

  it('groups the same error by fingerprint', async () => {
    const err = (msg: string, file: string) => ({
      k: 'error' as const,
      th: 'sim' as const,
      t: 1,
      msg,
      stack: `TypeError: ${msg}\n    at step (http://x/assets/${file}:10:5)`,
    });
    await obsPost(batch([err('x is undefined (12)', 'sim-11aa22bb.js')], 'sess-a'));
    await obsPost(batch([err('x is undefined (40)', 'sim-99ff88ee.js')], 'sess-b'));
    await obsPost(batch([err('something else', 'sim-11aa22bb.js')], 'sess-c'));
    const rows = w.query<{ count: number; message: string; resolved_stack: string | null }>(
      'SELECT count, message, resolved_stack FROM errors ORDER BY count DESC',
    );
    expect(rows.map((r) => r.count)).toEqual([2, 1]);
    expect(rows.every((r) => r.resolved_stack === null)).toBe(true);
  });

  it('rejects malformed and oversized batches', async () => {
    expect((await obsPost('nope')).status).toBe(400);
    expect((await obsPost({ v: 1 })).status).toBe(400);
    const big = batch([{ k: 'event', n: 'x', th: 'main', t: 1, d: { pad: 'x'.repeat(70_000) } }]);
    expect((await obsPost(big)).status).toBe(413);
    expect((await w.fetch('/_/obs')).status).toBe(405);
  });

  it('rate-limits one session', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) statuses.push((await obsPost(batch([], 'flood'))).status);
    expect(statuses.slice(0, 20).every((s) => s === 204)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it('drops batches that carry the opt-out cookie', async () => {
    const res = await obsPost(
      batch([{ k: 'event', n: 'opted-out', th: 'main', t: 1 }], 'sess-off'),
      {
        Cookie: 'arcward_telemetry=off',
      },
    );
    expect(res.status).toBe(204);
    expect(w.query("SELECT * FROM events WHERE name = 'opted-out'")).toEqual([]);
  });
});

describe('dev routes', () => {
  it('lists recent errors and reports', async () => {
    const res = await w.fetch('/_/dev/recent');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Recent telemetry');
    expect(html).toContain('x is undefined');
    expect(html).toContain('unresponsive');
  });
  it('health checks the database and enforces GET/HEAD on health and dev routes', async () => {
    expect(await (await w.fetch('/_/health?db=1')).json()).toMatchObject({ ok: true, db: 'ok' });
    const postHealth = await w.fetch('/_/health', { method: 'POST' });
    expect(postHealth.status).toBe(405);
    expect(postHealth.headers.get('allow')).toBe('GET, HEAD');
    await postHealth.arrayBuffer();

    const postRecent = await w.fetch('/_/dev/recent', { method: 'POST' });
    expect(postRecent.status).toBe(405);
    expect(postRecent.headers.get('allow')).toBe('GET, HEAD');
    await postRecent.arrayBuffer();
  });

  it('rejects encoded traversal on surface and model static asset prefixes with 404 JSON', async () => {
    for (const bad of [
      '/assets/surfaces/foo%5cbar.png',
      '/assets/surfaces/%252e%252e/manifest.json',
      '/assets/models/%252e%252e/manifest.json',
      '/assets/models/ruins%2f..%2fbad.glb',
    ]) {
      const res = await w.fetch(bad);
      expect(res.status, bad).toBe(404);
      expect(res.headers.get('content-type'), bad).toMatch(/^application\/json/);
      await res.arrayBuffer();
    }
  });
});

describe('Open Graph postcard routes (#175)', () => {
  it('renders /_/og/card.png as 1200x630 PNG with CORP: cross-origin and 405s non-GET/HEAD', async () => {
    const res = await w.fetch('/_/og/card.png?c=great&t=0.5');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(res.headers.get('vary')).toBeNull();
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.byteLength).toBeLessThan(40 * 1024);
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(dv.getUint32(16, false)).toBe(1200);
    expect(dv.getUint32(20, false)).toBe(630);

    const head = await w.fetch('/_/og/card.png?c=great&t=0.5', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('image/png');
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    const post = await w.fetch('/_/og/card.png', { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD');
    await post.arrayBuffer();
  });

  it('injects safe OG tags on /r/ and /w/ HTML while preserving isolation headers and XSS safety', async () => {
    const res = await w.fetch('/r/amber-hollow?t=0.45');
    expect(res.status).toBe(200);
    for (const h of REQUIRED) expect(res.headers.get(h), h).toBeTruthy();
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    const html = await res.text();
    expect(html).toContain(
      '<meta property="og:title" content="amber-hollow — Tuned Ring · Arcward">',
    );
    expect(html).toContain('<meta property="og:image:width" content="1200">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('<meta name="twitter:image:alt"');
    // Fallback to /_/og/card.png when static /og/world-tuned.jpg is absent in ASSETS.
    expect(html).toContain('<meta property="og:image" content="http://arcward.app/_/og/card.png?');
    expect(html).toContain('<meta property="og:image:type" content="image/png">');

    const shared = await w.fetch('/w/amber-hollow');
    expect(shared.status).toBe(200);
    const sharedHtml = await shared.text();
    expect(sharedHtml).toContain('Shared world');
    expect(shared.headers.get('cross-origin-resource-policy')).toBe('same-origin');

    // Present static /og/world-island-three-banded.jpg resolves directly with image/jpeg.
    const cylHtml = await (await w.fetch('/w/island-three-banded')).text();
    expect(cylHtml).toContain(
      '<meta property="og:image" content="http://arcward.app/og/world-island-three-banded.jpg">',
    );
    expect(cylHtml).toContain('<meta property="og:image:type" content="image/jpeg">');

    const xss = await w.fetch('/r/%22%27><script>alert(1)<%2Fscript>?class=bishop');
    expect(xss.status).toBe(200);
    const xssHtml = await xss.text();
    expect(xssHtml).toContain('<meta property="og:title" content="Bishop Ring · Arcward">');
    expect(xssHtml).toContain(
      '<meta property="og:description" content="Untouched ring · Bishop Ring',
    );
    expect(xssHtml.toLowerCase()).not.toContain('<script');
    expect(xssHtml).not.toContain('alert(1)');
    expect(xssHtml).not.toContain("'><");
    expect(xssHtml).not.toContain('"><meta><script');
    expect(xssHtml).toContain('<link rel="canonical" href="http://arcward.app/">');
    expect(xssHtml).toContain('<meta property="og:url" content="http://arcward.app/">');

    // HEAD /r/* and /w/* must preserve an empty body without injecting raw tags (#932).
    const headWorld = await w.fetch('/r/amber-hollow', { method: 'HEAD' });
    expect(headWorld.status).toBe(200);
    expect(headWorld.headers.get('content-type')).toContain('text/html');
    expect(headWorld.headers.get('etag')).toBeNull();
    expect((await headWorld.arrayBuffer()).byteLength).toBe(0);

    // Dollar-sign replacement sequences in path suffixes must never corrupt HTML tags (#932).
    const dollarRes = await w.fetch("/r/amber-hollow/deep/$'$$$&");
    expect(dollarRes.status).toBe(200);
    const dollarHtml = await dollarRes.text();
    expect(dollarHtml.match(/<title>/g)).toHaveLength(1);
    expect(dollarHtml).toContain('<link rel="canonical" href="');
  });

  it('serves static /og/* images and PNG app icons with CORP: cross-origin and 404/405 guards (#4823)', async () => {
    for (const [path, expectedCt] of [
      ['/og/home.jpg', 'image/jpeg'],
      ['/og/world-island-three-banded.jpg', 'image/jpeg'],
      ['/apple-touch-icon.png', 'image/png'],
      ['/icon-192.png', 'image/png'],
      ['/icon-512.png', 'image/png'],
      ['/favicon-32.png', 'image/png'],
    ] as const) {
      const res = await w.fetch(path, {
        headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' },
      });
      await res.arrayBuffer();
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toBe(expectedCt);
      expect(res.headers.get('cross-origin-resource-policy'), path).toBe('cross-origin');
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(res.headers.get('cache-control'), path).toBe('public, max-age=31536000, immutable');
      expect(res.headers.get('vary'), path).toBeNull();
      expect(res.headers.get('cross-origin-opener-policy'), path).toBeNull();
    }

    for (const badPath of ['/og/missing.jpg', '/og/%252e%252e/home.jpg', '/og/script.html']) {
      const res = await w.fetch(badPath);
      expect(res.status, badPath).toBe(404);
      expect(res.headers.get('content-type'), badPath).toContain('application/json');
      await res.arrayBuffer();
    }

    const post = await w.fetch('/og/home.jpg', { method: 'POST' });
    expect(post.status).toBe(405);
    await post.arrayBuffer();
  });

  it('serves /day/<date> and /day/today with OG cards, no-store past 00:00 UTC, future clamping, and flag-free preboot (#4979)', async () => {
    const pinnedDaily = ringOfTheDay('2026-12-11');
    const fixedRes = await w.fetch('/day/2026-12-11');
    expect(fixedRes.status).toBe(200);
    expect(fixedRes.headers.get('cache-control')).toBe('no-cache, no-transform');
    for (const h of REQUIRED) expect(fixedRes.headers.get(h), h).toBeTruthy();
    const fixedHtml = await fixedRes.text();
    expect(fixedHtml).toContain(pinnedDaily.ring);
    expect(fixedHtml).toContain('Ring of 2026-12-11');
    expect(fixedHtml).toContain('property="og:image"');
    expect(fixedHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(fixedHtml).toContain('history.replaceState');
    expect(fixedHtml).toContain(formatAddress(pinnedDaily.address));

    const today = dayOf(Date.now());
    const todayDaily = ringOfTheDay(today);
    for (const dynamicPath of ['/day/today', '/day', '/day/2099-12-31', '/day/not-a-date']) {
      const res = await w.fetch(dynamicPath);
      expect(res.status, dynamicPath).toBe(200);
      expect(res.headers.get('cache-control'), dynamicPath).toBe('no-store, no-transform');
      const html = await res.text();
      expect(html, dynamicPath).toContain(todayDaily.ring);
      expect(html, dynamicPath).toContain(`Ring of ${today}`);
      expect(html, dynamicPath).toContain('property="og:image"');
      expect(html, dynamicPath).toContain(formatAddress(todayDaily.address));
      expect(html, dynamicPath).not.toContain('2099-12-31');
    }

    const headToday = await w.fetch('/day/today', { method: 'HEAD' });
    expect(headToday.status).toBe(200);
    expect(headToday.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(headToday.headers.get('content-type')).toContain('text/html');
    expect(headToday.headers.get('etag')).toBeNull();
    expect((await headToday.arrayBuffer()).byteLength).toBe(0);

    const postDay = await w.fetch('/day/today', { method: 'POST' });
    expect(postDay.status).toBe(405);
    expect(postDay.headers.get('allow')).toBe('GET, HEAD');
    await postDay.arrayBuffer();
  });
});

describe('Phase-1 shared-world async persistence (/_/w/ + /admin/api/world/rollback)', () => {
  it('stores validated ops in D1, serves region queries, and supports 1-action admin rollback', async () => {
    const post = await w.fetch('/_/w/amber-hollow/ops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rs: 2,
        ru: -3,
        kind: 'cairn',
        action: 'place',
        entityId: 'cairn-e2e-1',
        clientOpId: 'op-e2e-1',
        authorId: 'guest:tavu-mirel',
        authorKind: 'human',
        simTimeS: 15,
        payload: {
          cairnKind: 'trail',
          pos: { ts0: 4, s: 12, u: -5, h: 100 },
          phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'arch' },
        },
      }),
    });
    expect(post.status).toBe(201);
    const created = (await post.json()) as {
      ok: boolean;
      op: { seq: number; kind: string; authorId: string };
    };
    expect(created.op.authorId).toMatch(/^p_[a-f0-9]{32}$/);
    expect(created.ok).toBe(true);
    expect(created.op.kind).toBe('cairn');

    // Overlap the independent SQLite inspection with the Worker region read.
    const regionRead = w.fetch('/_/w/amber-hollow/region/2/-3?since=0');
    const rows = w.query<{ entity_id: string; hidden: number }>(
      'SELECT entity_id, hidden FROM world_ops WHERE ring_key = ?',
      'amber-hollow',
    );
    const region = await regionRead;
    expect(region.status).toBe(200);
    const body = (await region.json()) as {
      region: { rs: number; ru: number; edgeM: number };
      ops: { entityId: string }[];
    };
    expect(body.region).toEqual({ rs: 2, ru: -3, edgeM: 2048 });
    expect(body.ops.map((o) => o.entityId)).toEqual(['cairn-e2e-1']);

    expect(rows).toEqual([{ entity_id: 'cairn-e2e-1', hidden: 0 }]);

    const rb = await w.fetch('/admin/api/world/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorId: created.op.authorId, ringKey: 'amber-hollow' }),
    });
    expect(rb.status).toBe(200);
    const rbBody = (await rb.json()) as { ok: boolean; hiddenCount: number };
    expect(rbBody.ok).toBe(true);
    expect(rbBody.hiddenCount).toBe(1);

    const after = await w.fetch(`/_/w/amber-hollow/region/2/-3?since=${created.op.seq}`);
    expect(after.status).toBe(200);
    const afterBody = (await after.json()) as { ops: unknown[] };
    expect(afterBody.ops).toEqual([
      expect.objectContaining({
        entityId: 'cairn-e2e-1',
        action: 'remove',
        authorId: 'moderation',
        payload: {},
      }),
    ]);
  });
});

describe('Remote Headless MCP Server (/mcp Streamable HTTP inside workerd + D1)', () => {
  it('runs initialize, tools/list, place_cairn, observe_surroundings, sample_local_grid, and render_topo_card inside real workerd', async () => {
    const disc = await w.fetch('/mcp');
    expect(disc.status).toBe(200);
    const discBody = (await disc.json()) as { endpoint: string; tools: string[] };
    expect(discBody.endpoint).toBe('/mcp');
    expect(discBody.tools).toContain('observe_surroundings');
    expect(discBody.tools).toContain('render_topo_card');

    const agentHeaders = {
      ...(await testSession(w)).agent,
      'Content-Type': 'application/json',
      'X-Arcward-Agent-Id': 'agent:workerd:e2e-1',
    };

    const place = await w.fetch('/mcp', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'place_cairn',
          arguments: {
            ringKey: 'amber-hollow',
            pos: { ts0: 0, s: 14, u: 2, h: 100 },
            cairnKind: 'trail',
            phrase: {
              direction: 'spinward',
              subject: 'overlook',
              distance: '200m',
              glyph: 'arch',
            },
            entityId: 'workerd-cairn-1',
            clientOpId: 'workerd-op-1',
            simTimeS: 42,
          },
        },
      }),
    });
    expect(place.status).toBe(200);
    const placeBody = (await place.json()) as {
      result: { structuredContent: { ok: boolean; authorKind: string } };
    };
    expect(placeBody.result.structuredContent.ok).toBe(true);
    expect(placeBody.result.structuredContent.authorKind).toBe('agent');

    const obs = await w.fetch('/mcp', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'observe_surroundings',
          arguments: {
            ringKey: 'amber-hollow',
            pos: { ts0: 0, s: 10, u: 0, h: 100 },
            radiusM: 2_000,
          },
        },
      }),
    });
    expect(obs.status).toBe(200);
    const obsBody = (await obs.json()) as {
      result: { structuredContent: { surroundings: { radar: { id: string }[] } } };
    };
    expect(obsBody.result.structuredContent.surroundings.radar.map((r) => r.id)).toContain(
      `cairn:${aliasEntityId('workerd-cairn-1')}`,
    );

    const card = await w.fetch('/mcp', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'render_topo_card',
          arguments: { ringKey: 'amber-hollow', view: 'topdown', radiusM: 160 },
        },
      }),
    });
    expect(card.status).toBe(200);
    const cardBody = (await card.json()) as {
      result: { structuredContent: { mimeType: string; svg: string } };
    };
    expect(cardBody.result.structuredContent.mimeType).toBe('image/svg+xml');
    expect(cardBody.result.structuredContent.svg).toContain('<svg ');

    // MCP v2: O'Neill habitat inspection + plan_route + get_shared_world_activity inside real workerd!
    const route = await w.fetch('/mcp', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'plan_route',
          arguments: {
            ringKey: 'island-three-banded',
            pos: { ts0: 45, s: 0, u: 0, h: 10 },
            target: { kind: 'bearing', bearingDeg: 0, distM: 2_000 },
            steps: 6,
          },
        },
      }),
    });
    expect(route.status).toBe(200);
    const routeBody = (await route.json()) as {
      result: {
        structuredContent: {
          habitat: { isCylinder: boolean; bands: number };
          route: { warnings: { code: string }[] };
        };
      };
    };
    expect(routeBody.result.structuredContent.habitat.isCylinder).toBe(true);
    expect(routeBody.result.structuredContent.habitat.bands).toBe(6);
    expect(
      routeBody.result.structuredContent.route.warnings.some((x) => x.code === 'window_strip'),
    ).toBe(true);

    const activity = await w.fetch('/mcp', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'get_shared_world_activity',
          arguments: { ringKey: 'amber-hollow' },
        },
      }),
    });
    expect(activity.status).toBe(200);
    const activityBody = (await activity.json()) as {
      result: { structuredContent: { counts: { total: number } } };
    };
    expect(activityBody.result.structuredContent.counts.total).toBeGreaterThanOrEqual(1);
  });
});

function probeWsUpgradeStatus(baseUrl: URL, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ statusCode: number; upgradeHeader?: string }>((resolve, reject) => {
    const req = http.request(new URL(path, baseUrl), {
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13',
        Origin: baseUrl.origin,
        ...headers,
      },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ statusCode: res.statusCode ?? 101, upgradeHeader: res.headers.upgrade });
    });
    req.on('response', (res) => {
      res.resume();
      resolve({ statusCode: res.statusCode ?? 0 });
    });
    req.on('error', reject);
    req.end();
  });
}

function openRealWs(url: string): Promise<{
  ws: WebSocket;
  nextJson: (
    predicate?: (msg: Record<string, unknown>) => boolean,
  ) => Promise<Record<string, unknown>>;
  nextBinary: () => Promise<Uint8Array>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const jsonQueue: Record<string, unknown>[] = [];
    const binQueue: Uint8Array[] = [];
    const jsonWaiters: Array<{
      predicate?: (msg: Record<string, unknown>) => boolean;
      resolve: (msg: Record<string, unknown>) => void;
    }> = [];
    const binWaiters: Array<(bytes: Uint8Array) => void> = [];

    ws.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') {
        const parsed = JSON.parse(ev.data) as Record<string, unknown>;
        const idx = jsonWaiters.findIndex((w) => !w.predicate || w.predicate(parsed));
        if (idx >= 0) {
          const [waiter] = jsonWaiters.splice(idx, 1);
          waiter?.resolve(parsed);
        } else {
          jsonQueue.push(parsed);
        }
      } else if (ev.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(ev.data);
        const waiter = binWaiters.shift();
        if (waiter) waiter(bytes);
        else binQueue.push(bytes);
      }
    });

    const timer = setTimeout(() => reject(new Error(`WebSocket open timeout: ${url}`)), 10_000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve({
        ws,
        nextJson(predicate) {
          const idx = jsonQueue.findIndex((m) => !predicate || predicate(m));
          if (idx >= 0) {
            return Promise.resolve(jsonQueue.splice(idx, 1)[0] as Record<string, unknown>);
          }
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error(`WS json timeout: ${url}`)), 10_000);
            jsonWaiters.push({
              predicate,
              resolve: (m) => {
                clearTimeout(t);
                res(m);
              },
            });
          });
        },
        nextBinary() {
          if (binQueue.length > 0) return Promise.resolve(binQueue.shift() as Uint8Array);
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error(`WS binary timeout: ${url}`)), 10_000);
            binWaiters.push((b) => {
              clearTimeout(t);
              res(b);
            });
          });
        },
        close() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) {
              res();
              return;
            }
            ws.addEventListener('close', () => res(), { once: true });
            ws.close(1000, 'test-done');
          });
        },
      });
    });
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe('Phase-2 live-presence Durable Objects in real workerd (#5490)', () => {
  const canonicalRing = '1-dev%3A6e849f727f1b56b4%3A4cf6d643b0d48af9';
  const shardPath = `/_/w/${canonicalRing}/shard/437/-93/ws`;
  const presenceWsPath = `/_/w/${canonicalRing}/presence/ws`;

  it('upgrades /_/w/1-dev.../shard/437/-93/ws (101) through RegionShardDO and relays pings + 44-byte poses', async () => {
    const probe = await probeWsUpgradeStatus(w.url, shardPath);
    expect(probe.statusCode).toBe(101);

    const wsOrigin = `ws://${w.url.host}`;
    // Exercise the ignored agent claim on the same 101 that must relay a human pose.
    const clientA = await openRealWs(`${wsOrigin}${shardPath}?authorId=agent:claude:spoof`);
    const clientB = await openRealWs(`${wsOrigin}${shardPath}`);
    try {
      const welcomeA = await clientA.nextJson((m) => m.type === 'welcome');
      const welcomeB = await clientB.nextJson((m) => m.type === 'welcome');
      expect(welcomeA.actorKind).toBe('human');
      expect(welcomeB.actorKind).toBe('human');
      expect(welcomeA.entityId).not.toBe(welcomeB.entityId);

      clientA.ws.send(JSON.stringify({ type: 'ping', ts: 4242 }));
      const pong = await clientA.nextJson((m) => m.type === 'pong');
      expect(pong.ts).toBe(4242);

      const poseBytes = encodePosePacket({
        version: 1,
        actorKind: 'human',
        mode: 'walk',
        emote: 'wave',
        entityId: 999,
        simTick: 7,
        sRegionM: 320,
        uRegionM: 140,
        h: 22,
        yawRad: 0.5,
        pitchRad: 0,
        vx: 3.5,
        vy: 0,
        vz: 0,
        rs: 437,
        ru: -93,
      });
      clientA.ws.send(poseBytes.slice());
      const received = await clientB.nextBinary();
      expect(received.byteLength).toBe(POSE_PACKET_BYTES);
      const decoded = decodePosePacket(received);
      expect(decoded?.entityId).toBe(welcomeA.entityId);
      expect(decoded?.actorKind).toBe('human');
      expect(decoded?.sRegionM).toBeCloseTo(320, 2);
    } finally {
      await clientA.close();
      await clientB.close();
    }
  });

  it('upgrades /_/w/1-dev.../presence/ws (101) through RingPresenceDO and serves HTTP heartbeat/constellations', async () => {
    const probe = await probeWsUpgradeStatus(w.url, presenceWsPath);
    expect(probe.statusCode).toBe(101);

    const wsOrigin = `ws://${w.url.host}`;
    const client = await openRealWs(`${wsOrigin}${presenceWsPath}`);
    try {
      const initialSummary = await client.nextJson((m) => m.type === 'summary');
      expect(initialSummary.humanCount).toBeGreaterThanOrEqual(1);

      client.ws.send(
        JSON.stringify({
          type: 'hello',
          entityId: 11,
          actorKind: 'human',
          visibility: 'stealth',
          hideAgents: false,
        }),
      );
      const helloAck = await client.nextJson((m) => m.type === 'hello_ack');
      expect(helloAck.visibility).toBe('stealth');

      client.ws.send(
        JSON.stringify({
          type: 'heartbeat',
          entityId: 11,
          actorKind: 'human',
          visibility: 'public',
          activity: 'walk',
          ts: 77_000,
          rs: 437,
          ru: -93,
        }),
      );
      const hbAck = await client.nextJson((m) => m.type === 'heartbeat_ack');
      expect(hbAck.ts).toBe(77_000);

      client.ws.send(JSON.stringify({ type: 'ping', ts: 88_000 }));
      const pong = await client.nextJson((m) => m.type === 'pong');
      expect(pong.ts).toBe(88_000);

      const constRes = await w.fetch(`/_/w/${canonicalRing}/presence/constellations`);
      expect(constRes.status).toBe(200);
      const constBody = (await constRes.json()) as {
        totalHumans: number;
        sectors: { sectorKey: string }[];
      };
      expect(constBody.totalHumans).toBeGreaterThanOrEqual(1);
      expect(constBody.sectors.some((s) => s.sectorKey === 'r437:-93')).toBe(true);
    } finally {
      await client.close();
    }

    // HTTP POST/DELETE heartbeat on RingPresenceDO.
    const postHb = await w.fetch('/_/w/amber-hollow/presence/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        authorId: 'guest:e2e-http',
        actorKind: 'human',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
      }),
    });
    expect(postHb.status).toBe(200);
    const cookie = postHb.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    const delHb = await w.fetch('/_/w/amber-hollow/presence/heartbeat', {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(await delHb.json()).toEqual({ ok: true, removed: true });
  });

  it('rejects cross-origin and non-upgrades and ignores client agent claims in workerd', async () => {
    const crossOrigin = await probeWsUpgradeStatus(w.url, shardPath, {
      Origin: 'https://evil.example',
    });
    expect(crossOrigin.statusCode).toBe(403);

    const noUpgrade = await w.fetch(shardPath);
    expect(noUpgrade.status).toBe(426);
    await noUpgrade.arrayBuffer();

    const spoofedAgentHb = await w.fetch('/_/w/amber-hollow/presence/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        authorId: 'agent:claude:spoof',
        actorKind: 'agent',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'surveying',
      }),
    });
    expect(spoofedAgentHb.status).toBe(200);
    await spoofedAgentHb.arrayBuffer();

    const spoofedAgentDel = await w.fetch(
      '/_/w/amber-hollow/presence/heartbeat?authorId=agent:claude:spoof',
      { method: 'DELETE' },
    );
    expect(await spoofedAgentDel.json()).toEqual({ ok: true, removed: false });

    const crossOriginHb = await w.fetch('/_/w/amber-hollow/presence/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({
        authorId: 'guest:e2e-http',
        actorKind: 'human',
        visibility: 'public',
        sectorKey: 'tavu-mirel',
        activity: 'exploring',
      }),
    });
    expect(crossOriginHb.status).toBe(403);
    await crossOriginHb.arrayBuffer();
  });
});

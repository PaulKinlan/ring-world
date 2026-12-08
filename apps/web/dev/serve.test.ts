// The dev server end to end: Vite with the collector Worker in front.
import { resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const web = resolve(import.meta.dirname, '..');
let server: ViteDevServer;
let base: string;

async function get(
  path: string,
): Promise<{ status: number; headers: Record<string, string | undefined>; body: string }> {
  const r = await fetch(`${base}${path}`, {
    headers: { accept: 'text/html,*/*' },
    redirect: 'manual',
  });
  const headers: Record<string, string | undefined> = {};
  r.headers.forEach((v, k) => {
    headers[k] = v;
  });
  return { status: r.status, headers, body: await r.text() };
}

beforeAll(async () => {
  server = await createServer({
    root: web,
    configFile: resolve(web, 'vite.config.ts'),
    logLevel: 'silent',
    server: { port: 0, open: false },
  });
  await server.listen();
  const addr = server.httpServer?.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  base = `http://localhost:${addr.port}`;
});

afterAll(async () => {
  await server?.close();
});

describe('pnpm dev', () => {
  it('serves the game with the isolation and reporting headers', async () => {
    // A position with a comma is redirected to %2C first: issue #103 (collector).
    for (const path of ['/', '/r/amber-hollow/tavu-mirel?t=0.5', '/src/workers/render.ts']) {
      const r = await get(path);
      expect(r.status, path).toBe(200);
      expect(r.headers['cross-origin-opener-policy'], path).toMatch(/^same-origin/);
      expect(r.headers['cross-origin-embedder-policy'], path).toMatch(/^require-corp/);
      expect(r.headers['reporting-endpoints'], path).toBe(`default="${base}/_/reports"`);
    }
    expect((await get('/r/amber-hollow')).body).toContain('id="game"');
  });

  it('runs the collector routes', async () => {
    const r = await get('/_/health');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ ok: true, env: 'dev' });
  });

  it('serves the workbench index', async () => {
    const r = await get('/wb/');
    expect(r.status).toBe(200);
    expect(r.body).toContain('Workbenches');
    expect(r.headers['cross-origin-embedder-policy']).toMatch(/^require-corp/);
  });

  it('serves committed /assets/surfaces/ manifest and KTX2/PNG textures and 404s missing files (#569)', async () => {
    const manifest = await get('/assets/surfaces/manifest.json');
    expect(manifest.status).toBe(200);
    expect(manifest.headers['content-type']).toMatch(/^application\/json/);
    expect(manifest.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(manifest.headers['cross-origin-embedder-policy']).toMatch(/^require-corp/);
    expect(JSON.parse(manifest.body)).toMatchObject({ version: 1 });

    const ktxRes = await fetch(`${base}/assets/surfaces/1k/bc/rock-layered.normal.ktx2`);
    expect(ktxRes.status).toBe(200);
    expect(ktxRes.headers.get('content-type')).toBe('image/ktx2');
    expect(ktxRes.headers.get('cache-control')).toContain('immutable');
    const ktxBytes = new Uint8Array(await ktxRes.arrayBuffer());
    // KTX2 identifier starts with 0xAB 'K' 'T' 'X' ' ' '2' '0'
    expect(Array.from(ktxBytes.slice(0, 7))).toEqual([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30]);

    const pngRes = await fetch(`${base}/assets/surfaces/1k/fallback/rock-layered.normal.png`);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    expect(pngRes.headers.get('cache-control')).toContain('immutable');
    const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const headRes = await fetch(`${base}/assets/surfaces/1k/bc/rock-layered.normal.ktx2`, {
      method: 'HEAD',
    });
    expect(headRes.status).toBe(200);
    expect(Number(headRes.headers.get('content-length'))).toBe(ktxBytes.byteLength);

    expect((await get('/assets/surfaces/README.md')).status).toBe(404);
    expect((await get('/assets/surfaces/1k/bc/missing.normal.ktx2')).status).toBe(404);
  });
});

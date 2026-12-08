// The dev server end to end: Vite over HTTPS with the collector Worker in front.
import { request } from 'node:https';
import { resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { devCert } from './cert.ts';

const web = resolve(import.meta.dirname, '..');
let server: ViteDevServer;
let base: string;

function get(path: string): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  const ca = devCert(resolve(web, 'node_modules/.cache/arcward-dev-cert')).cert;
  return new Promise((res, rej) => {
    const req = request(`${base}${path}`, { ca, headers: { accept: 'text/html,*/*' } }, (r) => {
      let body = '';
      r.setEncoding('utf8');
      r.on('data', (c: string) => {
        body += c;
      });
      r.on('end', () => res({ status: r.statusCode ?? 0, headers: r.headers, body }));
    });
    req.on('error', rej);
    req.end();
  });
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
  base = `https://localhost:${addr.port}`;
});

afterAll(async () => {
  await server?.close();
});

describe('pnpm dev', () => {
  it('serves the game over HTTPS with the isolation and reporting headers', async () => {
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
});

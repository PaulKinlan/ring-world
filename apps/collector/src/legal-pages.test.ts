// Privacy and terms pages (task launch-privacy-and-terms, #5899): served through the Worker
// with the page headers and enforced CSP, and the static files need no inline script.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from './env.ts';
import { withHeaders } from './headers.ts';
import { route } from './router.ts';

const LEGAL_DIR = new URL('../../web/public/legal/', import.meta.url);
const readPage = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`${name}/index.html`, LEGAL_DIR)), 'utf8');

const PAGES = [
  { name: 'privacy', heading: '<h1>Privacy</h1>' },
  { name: 'terms', heading: '<h1>Terms of use</h1>' },
] as const;

function makeEnv(): Env {
  return {
    ENV: 'prod',
    ISOLATION_MODE: 'enforce',
    ASSETS: {
      fetch: async (input: Request | string) => {
        const req = typeof input === 'string' ? new Request(input) : input;
        const pathname = new URL(req.url).pathname;
        const page = PAGES.find((p) => pathname === `/legal/${p.name}/index.html`);
        // Wrangler Static Assets redirects /x/index.html to /x/; the router follows it.
        if (page)
          return new Response(null, { status: 307, headers: { Location: `/legal/${page.name}/` } });
        const dir = PAGES.find((p) => pathname === `/legal/${p.name}/`);
        if (dir) {
          return new Response(readPage(dir.name), {
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('not found', {
          status: 404,
          headers: { 'Content-Type': 'text/plain' },
        });
      },
    },
  } as unknown as Env;
}

describe('legal pages through the Worker', () => {
  it('serves /legal/privacy and /legal/terms with enforced CSP and page headers', async () => {
    const env = makeEnv();
    for (const { name, heading } of PAGES) {
      for (const path of [`/legal/${name}`, `/legal/${name}/`]) {
        const req = new Request(`https://arcward.app${path}`);
        const res = withHeaders(await route(req, env), req, env);
        expect(res.status, path).toBe(200);
        expect(res.headers.get('Content-Type'), path).toBe('text/html; charset=utf-8');
        expect(res.headers.get('Cache-Control'), path).toBe('no-cache, no-transform');
        expect(res.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
        expect(res.headers.get('Cross-Origin-Opener-Policy'), path).toContain('same-origin');
        expect(res.headers.get('Cross-Origin-Embedder-Policy'), path).toContain('require-corp');
        const csp = res.headers.get('Content-Security-Policy') ?? '';
        const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src ')) ?? '';
        expect(scriptSrc, path).toMatch(/^script-src 'self'(?:\s|$)/);
        expect(scriptSrc, path).not.toContain("'unsafe-inline'");
        expect(scriptSrc, path).not.toContain("'nonce-");
        expect(await res.text(), path).toContain(heading);

        const post = await route(
          new Request(`https://arcward.app${path}`, { method: 'POST' }),
          env,
        );
        expect(post.status, `POST ${path}`).toBe(405);
      }
    }
  });

  it('leaves out the crash report endpoint for players who opted out', async () => {
    const req = new Request('https://arcward.app/legal/privacy', { headers: { 'Sec-GPC': '1' } });
    const res = withHeaders(await route(req, makeEnv()), req, makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy') ?? '').not.toContain('report-to');
  });
});

describe('legal page files', () => {
  for (const { name } of PAGES) {
    const html = readPage(name);

    it(`${name}: no script, no inline style or handlers, so CSP needs no exception`, () => {
      expect(html).not.toMatch(/<script\b/i);
      expect(html).not.toMatch(/<style\b/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/\sstyle\s*=/i);
      expect(html).toContain('<link rel="stylesheet" href="/legal/legal.css" />');
    });

    it(`${name}: names the operator and gives only the project contact address`, () => {
      expect(html).toContain('Paul Kinlan');
      expect(html).toContain('<a href="mailto:paul@arcward.app">paul@arcward.app</a>');
      expect(html).not.toContain('class="placeholder"');
      // Only the arcward.app contact address; never a personal mailbox.
      const emails = html.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
      expect(new Set(emails)).toEqual(new Set(['paul@arcward.app']));
    });

    it(`${name}: links to the other legal page`, () => {
      const other = name === 'privacy' ? 'terms' : 'privacy';
      expect(html).toContain(`href="/legal/${other}"`);
    });
  }

  it('privacy: says how to opt out and lists the browser stores', () => {
    const html = readPage('privacy');
    expect(html).toContain('Diagnostics Telemetry');
    expect(html).toContain('Global Privacy Control');
    expect(html).toContain('arcward_telemetry=off');
    expect(html).toContain('arcward_id');
    const block = html.slice(html.indexOf('save-specs:start'), html.indexOf('save-specs:end'));
    expect((block.match(/<tr><td>/g) ?? []).length).toBeGreaterThan(20);
  });
});

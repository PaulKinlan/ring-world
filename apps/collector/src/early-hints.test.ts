import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  appendEarlyHintLinks,
  EARLY_HINTS_ASSET_PATH,
  formatEarlyHintLinkHeader,
  parseEarlyHintManifest,
  resolveEarlyHintLinkValues,
} from './early-hints.ts';
import type { Env } from './env.ts';

function stripJsonComments(src: string): string {
  // Strip // line comments outside string literals.
  return src.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*/g, (m) => (m.startsWith('"') ? m : ''));
}

function globToRegExp(rule: string): RegExp {
  const escaped = rule
    .split('*')
    .map((part) => part.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${escaped}$`);
}

describe('build-for-deploy _headers, Early Hints, and selective run_worker_first (#5419)', () => {
  it('extracts safe boot modulepreload/style links and caps RFC 9842 _headers rules well below Wrangler limit', async () => {
    const deploy = (await import(
      new URL('../scripts/build-for-deploy.mjs', import.meta.url).href
    )) as {
      EARLY_HINTS_FILENAME: string;
      HEADERS_FILENAME: string;
      extractEarlyHintLinks: (
        html: string,
      ) => Array<{ href: string; rel: string; as: string; crossorigin: boolean }>;
      writeEarlyHintsManifest: (dir: string) => { links: unknown[] };
      writeStaticHeadersFile: (dir: string, opts?: { isolationMode?: string }) => string;
    };

    const dir = mkdtempSync(join(tmpdir(), 'arcward-headers-'));
    try {
      mkdirSync(join(dir, 'assets'), { recursive: true });
      writeFileSync(
        join(dir, 'index.html'),
        [
          '<!doctype html><html><head>',
          '<link rel="modulepreload" crossorigin href="/assets/rolldown-runtime-Ab12Cd34.js">',
          '<link rel="modulepreload" crossorigin href="/assets/app-Ef56_Gh8.js">',
          '<link rel="modulepreload" crossorigin href="/assets/rolldown-runtime-Ab12Cd34.js">',
          '<link rel="stylesheet" href="/assets/style-Ij90Kl12.css">',
          '<link rel="modulepreload" href="https://evil.example/a.js">',
          '<link rel="modulepreload" href="/assets/../secret.js">',
          '</head></html>',
        ].join(''),
      );

      writeFileSync(join(dir, 'assets', 'rolldown-runtime-Ab12Cd34.js'), 'x'.repeat(200));
      writeFileSync(join(dir, 'assets', 'app-Ef56_Gh8.js'), 'x'.repeat(500));
      writeFileSync(join(dir, 'assets', 'audio-worklet-Mn34Op56.js'), 'x'.repeat(300));
      writeFileSync(join(dir, 'assets', 'lut-Qr78St90.wasm'), 'x'.repeat(800));
      // Create 80 additional chunks to verify the 100-rule Cloudflare _headers limit is never exceeded.
      for (let i = 0; i < 80; i++) {
        const suffix = String(i).padStart(2, '0');
        writeFileSync(
          join(dir, 'assets', `chunk-${suffix}-Ab12Cd${suffix}.js`),
          'x'.repeat(50 + i),
        );
      }

      const manifest = deploy.writeEarlyHintsManifest(dir);
      expect(manifest.links).toEqual([
        {
          href: '/assets/rolldown-runtime-Ab12Cd34.js',
          rel: 'modulepreload',
          as: 'script',
          crossorigin: true,
        },
        {
          href: '/assets/app-Ef56_Gh8.js',
          rel: 'modulepreload',
          as: 'script',
          crossorigin: true,
        },
        {
          href: '/assets/style-Ij90Kl12.css',
          rel: 'preload',
          as: 'style',
          crossorigin: false,
        },
      ]);

      const headersText = deploy.writeStaticHeadersFile(dir);
      expect(readFileSync(join(dir, deploy.HEADERS_FILENAME), 'utf8')).toBe(headersText);
      const rulePaths = headersText
        .split('\n\n')
        .map((block) => block.trim())
        .filter(Boolean);
      expect(rulePaths.length).toBeLessThan(100);

      expect(headersText).toContain('/assets/*\n  Cross-Origin-Embedder-Policy: require-corp');
      expect(headersText).toContain('/assets/surfaces/*.ktx2\n  Content-Type: image/ktx2');
      expect(headersText).toContain('/assets/models/*.glb\n  Content-Type: model/gltf-binary');
      for (const manifestPath of [
        '/assets/surfaces/manifest.json',
        '/assets/models/manifest.json',
        '/assets/models/fauna/manifest.json',
        '/assets/flora/fronds/manifest.json',
      ]) {
        expect(headersText).toContain(
          `${manifestPath}\n  ! Cache-Control\n  Cache-Control: public, max-age=300, must-revalidate`,
        );
      }
      expect(headersText).toContain('/sw.js\n  Cross-Origin-Embedder-Policy: require-corp');
      expect(headersText).toContain('/og/*\n  Cross-Origin-Resource-Policy: cross-origin');
      expect(headersText).toContain(
        '/changelog.xml\n  Content-Type: application/rss+xml; charset=utf-8\n  Cross-Origin-Resource-Policy: cross-origin\n  X-Content-Type-Options: nosniff\n  Cache-Control: public, max-age=300',
      );
      expect(headersText).toContain(
        '/changelog.json\n  Content-Type: application/json; charset=utf-8\n  Cross-Origin-Resource-Policy: cross-origin\n  X-Content-Type-Options: nosniff\n  Cache-Control: public, max-age=300',
      );
      expect(headersText).toContain(
        '/benchmarks/data.json\n  Content-Type: application/json; charset=utf-8\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Resource-Policy: same-origin\n  X-Content-Type-Options: nosniff\n  Cache-Control: public, max-age=300',
      );
      expect(headersText).toContain(
        '/assets/rolldown-runtime-*.js\n  Use-As-Dictionary: match="/assets/rolldown-runtime-*.js", match-dest=("script" "worker")',
      );
      expect(headersText).toContain(
        '/assets/audio-worklet-*.js\n  Use-As-Dictionary: match="/assets/audio-worklet-*.js", match-dest=("script" "worker" "audioworklet")',
      );
      expect(headersText).toContain(
        '/assets/lut-*.wasm\n  Use-As-Dictionary: match="/assets/lut-*.wasm"',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('routes dynamic/HTML/internal paths to Worker first and leaves static assets direct in wrangler.jsonc', () => {
    const wranglerPath = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));
    const parsed = JSON.parse(stripJsonComments(readFileSync(wranglerPath, 'utf8'))) as {
      assets: { run_worker_first: string[]; not_found_handling: string };
      triggers: { crons: string[] };
    };
    const rules = parsed.assets.run_worker_first;
    expect(Array.isArray(rules)).toBe(true);
    expect(rules.length).toBeGreaterThan(5);
    expect(rules.length).toBeLessThanOrEqual(100);
    expect(parsed.assets.not_found_handling).toBe('none');
    expect(parsed.triggers.crons).toEqual(['*/5 * * * *', '0 * * * *']);

    const matchers = rules.map(globToRegExp);
    const hitsWorker = (path: string) => matchers.some((re) => re.test(path));

    // Must hit User Worker directly:
    for (const workerPath of [
      '/',
      '/bench/phone/',
      '/bench/phone/index.html',
      '/help/webgpu.html',
      '/changelog',
      '/changelog/',
      '/changelog.xml',
      '/changelog.json',
      '/benchmarks',
      '/benchmarks/',
      '/legal/privacy',
      '/legal/privacy/',
      '/legal/terms',
      '/legal/terms/',
      '/_/benchmarks/summary',
      '/r/amber-hollow/tavu-mirel/1,2',
      '/r/amber-hollow/fires',
      '/r/amber-hollow/repairs',
      '/w/kestrel',
      '/day/today',
      '/day/2026-12-12/atlas',
      '/_/obs',
      '/_/reports',
      '/_/health',
      '/_/og/card.png',
      '/_/w/kestrel/ops',
      '/admin',
      '/admin/api',
      '/mcp',
      '/health',
      '/__build-meta.json',
      '/__early-hints.json',
      '/__sourcemaps__/assets/main.js.map',
      '/assets/main-Ab12Cd34.js.map',
      '/assets/models/README.md',
    ]) {
      expect(hitsWorker(workerPath), `${workerPath} -> Worker`).toBe(true);
    }

    // Must bypass User Worker directly via Static Assets:
    for (const staticPath of [
      '/assets/main-Ab12Cd34.js',
      '/assets/style-Ef56_Gh8.css',
      '/assets/lut-Qr78St90.wasm',
      '/assets/surfaces/1k/bc/rock-layered.normal.ktx2',
      '/assets/surfaces/manifest.json',
      '/assets/models/ruins/plinth-1.deadbeef.glb',
      '/assets/models/manifest.json',
      '/og/home.jpg',
      '/og/world-great.jpg',
      '/apple-touch-icon.png',
      '/icon-192.png',
      '/icon-512.png',
      '/favicon-32.png',
      '/icon.svg',
      '/manifest.webmanifest',
      '/sw.js',
      '/benchmarks/data.json',
    ]) {
      expect(hitsWorker(staticPath), `${staticPath} -> Static Assets`).toBe(false);
    }
  });
});

describe('early-hints manifest parser & cache (#5419)', () => {
  it('validates manifest entries, rejects unsafe URLs, caches per Fetcher, and appends Link headers cleanly', async () => {
    expect(
      formatEarlyHintLinkHeader({
        href: '/assets/app-12345678.js',
        rel: 'modulepreload',
        as: 'script',
        crossorigin: true,
      }),
    ).toBe('</assets/app-12345678.js>; rel=modulepreload; as=script; crossorigin');

    expect(
      parseEarlyHintManifest({
        links: [
          { href: '/assets/a-12345678.js', rel: 'modulepreload', as: 'script', crossorigin: true },
          { href: '/assets/b-12345678.css', rel: 'preload', as: 'style', crossorigin: false },
          { href: '/assets/../evil.js', rel: 'modulepreload', as: 'script', crossorigin: true },
          { href: 'https://evil.test/x.js', rel: 'modulepreload', as: 'script', crossorigin: true },
        ],
      }),
    ).toEqual([
      '</assets/a-12345678.js>; rel=modulepreload; as=script; crossorigin',
      '</assets/b-12345678.css>; rel=preload; as=style',
    ]);

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            links: [
              {
                href: '/assets/boot-Ab12Cd34.js',
                rel: 'modulepreload',
                as: 'script',
                crossorigin: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    const env = { ASSETS: { fetch: fetchMock } } as unknown as Env;
    const req = new Request('https://arcward.app/');

    const first = await resolveEarlyHintLinkValues(req, env);
    const second = await resolveEarlyHintLinkValues(req, env);
    expect(first).toEqual([
      '</assets/boot-Ab12Cd34.js>; rel=modulepreload; as=script; crossorigin',
    ]);
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledReq = (fetchMock.mock.calls[0] as unknown as [Request])[0];
    expect(new URL(calledReq.url).pathname).toBe(EARLY_HINTS_ASSET_PATH);

    const out = appendEarlyHintLinks(new Response('ok'), first);
    expect(out.headers.get('Link')).toBe(
      '</assets/boot-Ab12Cd34.js>; rel=modulepreload; as=script; crossorigin',
    );
    const deduped = appendEarlyHintLinks(out, first);
    expect(deduped.headers.get('Link')).toBe(
      '</assets/boot-Ab12Cd34.js>; rel=modulepreload; as=script; crossorigin',
    );
  });
});

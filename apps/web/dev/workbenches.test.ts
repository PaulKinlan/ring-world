import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findWorkbenches, workbenches, workbenchIndex, workbenchTarget } from './workbenches.ts';

const repo = mkdtempSync(join(tmpdir(), 'arcward-wb-'));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

type MiddlewareFn = (
  req: { url?: string },
  res: { statusCode: number; setHeader: (k: string, v: string) => void; end: () => void },
  next: () => void,
) => void;

function extractMiddleware(targetRepo: string, cacheDir: string): MiddlewareFn {
  let mw: MiddlewareFn | undefined;
  const plugin = workbenches(targetRepo, cacheDir);
  const configure = plugin.configureServer as (srv: {
    middlewares: { use: (fn: MiddlewareFn) => void };
  }) => void;
  configure({
    middlewares: {
      use(fn) {
        mw = fn;
      },
    },
  });
  if (!mw) throw new Error('middleware not registered');
  return mw;
}

describe('workbench discovery', () => {
  mkdirSync(join(repo, 'packages/noise/workbench'), { recursive: true });
  mkdirSync(join(repo, 'packages/render/workbench'), { recursive: true });
  mkdirSync(join(repo, 'packages/core/src'), { recursive: true });
  writeFileSync(join(repo, 'packages/noise/workbench/fbm.html'), '');
  writeFileSync(join(repo, 'packages/noise/workbench/fbm.ts'), '');
  writeFileSync(join(repo, 'packages/noise/workbench/a.html'), '');
  writeFileSync(join(repo, 'packages/render/workbench/index.html'), '<title>Render Hub</title>');
  writeFileSync(join(repo, 'packages/render/workbench/sky.html'), '');

  it('finds packages/*/workbench/*.html with no list to edit', () => {
    expect(findWorkbenches(repo)).toEqual([
      { pkg: 'noise', file: 'a.html' },
      { pkg: 'noise', file: 'fbm.html' },
      { pkg: 'render', file: 'index.html' },
      { pkg: 'render', file: 'sky.html' },
    ]);
  });

  it('maps /wb/<pkg>/<file> into the package, and nothing outside it', () => {
    expect(workbenchTarget(repo, '/wb/noise/fbm.ts?import')).toBe(
      `/@fs${join(repo, 'packages/noise/workbench/fbm.ts')}?import`,
    );
    expect(workbenchTarget(repo, '/wb/noise/../src/index.ts')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/')).toBeUndefined();
    expect(workbenchTarget(repo, '/src/main.ts')).toBeUndefined();
  });

  it('renders dark-mode grouped gallery with package hubs or empty-state guidance', () => {
    const html = workbenchIndex(findWorkbenches(repo));
    expect(html).toContain('color-scheme: dark');
    expect(html).toContain('href="/wb/noise/fbm.html"');
    expect(html).toContain('href="/wb/render/"');
    expect(html).toContain('Open render hub');
    expect(workbenchIndex([], 'sky')).toContain(
      'No workbench in <code>packages/sky/workbench/</code>',
    );
  });

  it('redirects /wb and /wb/<pkg> to trailing slash and serves custom packages/<pkg>/workbench/index.html (#1743)', () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'arcward-wb-cache-'));
    try {
      const mw = extractMiddleware(repo, cacheDir);

      // 1. Bare /wb and /wb/<pkg> redirect to trailing slash while preserving query strings.
      for (const [inUrl, expectedLoc] of [
        ['/wb', '/wb/'],
        ['/wb?q=1', '/wb/?q=1'],
        ['/wb/render', '/wb/render/'],
        ['/wb/render?flags=hifi', '/wb/render/?flags=hifi'],
        ['/wb/noise', '/wb/noise/'],
      ] as const) {
        const headers: Record<string, string> = {};
        let ended = false;
        let nextCalled = false;
        const req = { url: inUrl };
        const res = {
          statusCode: 200,
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
          end: () => {
            ended = true;
          },
        };
        mw(req, res, () => {
          nextCalled = true;
        });
        expect(res.statusCode).toBe(302);
        expect(headers.Location).toBe(expectedLoc);
        expect(ended).toBe(true);
        expect(nextCalled).toBe(false);
      }

      // 2. /wb/render/ serves packages/render/workbench/index.html instead of bullet fallback.
      const customReq = { url: '/wb/render/?mode=ssr' };
      let customNext = false;
      mw(customReq, { statusCode: 200, setHeader: () => {}, end: () => {} }, () => {
        customNext = true;
      });
      expect(customNext).toBe(true);
      expect(customReq.url).toBe(
        `/@fs${join(repo, 'packages/render/workbench/index.html')}?mode=ssr`,
      );

      // 3. /wb/noise/ (no custom index.html) generates fallback gallery page cleanly.
      const fallbackReq = { url: '/wb/noise/' };
      let fallbackNext = false;
      mw(fallbackReq, { statusCode: 200, setHeader: () => {}, end: () => {} }, () => {
        fallbackNext = true;
      });
      expect(fallbackNext).toBe(true);
      expect(fallbackReq.url).toBe(`/@fs${join(cacheDir, 'noise.html')}`);
      expect(readFileSync(join(cacheDir, 'noise.html'), 'utf8')).toContain(
        'href="/wb/noise/fbm.html"',
      );
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('blocks URL-encoded, double-encoded, backslash, and NUL traversal in workbenchTarget and tolerates non-dir workbenches (#727)', () => {
    expect(workbenchTarget(repo, '/wb/noise/%2e%2e/%2e%2e/package.json')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/%252e%252e/src/index.ts')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/..%2fsrc/index.ts')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/..\\src\\index.ts')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/fbm.html%00.js')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/%E0%A4%A')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise//fbm.html')).toBeUndefined();

    // Missing packages/ dir or file named workbench does not throw.
    const emptyRepo = mkdtempSync(join(tmpdir(), 'arcward-wb-empty-'));
    try {
      expect(findWorkbenches(emptyRepo)).toEqual([]);
      mkdirSync(join(emptyRepo, 'packages/broken'), { recursive: true });
      writeFileSync(join(emptyRepo, 'packages/broken/workbench'), 'not a dir');
      expect(findWorkbenches(emptyRepo)).toEqual([]);
    } finally {
      rmSync(emptyRepo, { recursive: true, force: true });
    }
  });
});

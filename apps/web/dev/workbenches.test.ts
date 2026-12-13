import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  findWorkbenches,
  rewriteWorkbenchHtml,
  workbenches,
  workbenchIndex,
  workbenchSrcTarget,
  workbenchTarget,
} from './workbenches.ts';

const repo = mkdtempSync(join(tmpdir(), 'arcward-wb-'));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

type MiddlewareFn = (
  req: { url?: string; method?: string; headers?: Record<string, string | string[] | undefined> },
  res: { statusCode: number; setHeader: (k: string, v: string) => void; end: () => void },
  next: (err?: unknown) => void,
) => void;

function extractMiddleware(
  targetRepo: string,
  cacheDir: string,
  transformIndexHtml?: (url: string, html: string, originalUrl?: string) => Promise<string>,
): MiddlewareFn {
  let mw: MiddlewareFn | undefined;
  const plugin = workbenches(targetRepo, cacheDir);
  const configure = plugin.configureServer as (srv: {
    middlewares: { use: (fn: MiddlewareFn) => void };
    transformIndexHtml?: (url: string, html: string, originalUrl?: string) => Promise<string>;
  }) => void;
  configure({
    middlewares: {
      use(fn) {
        mw = fn;
      },
    },
    ...(transformIndexHtml ? { transformIndexHtml } : {}),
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

  it('rewrites ../src and package-local /src references and resolves /wb/src with Referer safely (#4982)', () => {
    mkdirSync(join(repo, 'packages/render/src/post'), { recursive: true });
    mkdirSync(join(repo, 'packages/render/src/ambient'), { recursive: true });
    writeFileSync(join(repo, 'packages/render/src/post/workbench.ts'), 'export {};\n');
    writeFileSync(join(repo, 'packages/render/src/ambient/workbench.ts'), 'export {};\n');

    const html = [
      '<!-- <script type="module" src="../src/post/workbench.ts"></script> -->',
      '<link rel="stylesheet" href="../src/post/style.css?v=1">',
      '<script type="module" src="../src/post/workbench.ts"></script>',
      '<script type="module" src="/src/ambient/workbench.ts"></script>',
      '<script type="module" src="/src/does-not-exist.ts"></script>',
      '<script type="module" src="./core.ts"></script>',
      '<script type="module">const s = \'<script src="../src/post/workbench.ts">\';</script>',
    ].join('\n');

    const out = rewriteWorkbenchHtml(html, repo, 'render');
    // Comment and inline script body string literals are untouched.
    expect(out).toContain(
      '<!-- <script type="module" src="../src/post/workbench.ts"></script> -->',
    );
    expect(out).toContain('const s = \'<script src="../src/post/workbench.ts">\';');
    // ../src and existing /src rewrite to /@fs inside packages/render/src.
    expect(out).toContain(
      `<link rel="stylesheet" href="/@fs${join(repo, 'packages/render/src/post/style.css')}?v=1">`,
    );
    expect(out).toContain(
      `<script type="module" src="/@fs${join(repo, 'packages/render/src/post/workbench.ts')}"></script>`,
    );
    expect(out).toContain(
      `<script type="module" src="/@fs${join(repo, 'packages/render/src/ambient/workbench.ts')}"></script>`,
    );
    // Missing /src/... and sibling ./core.ts stay untouched.
    expect(out).toContain('<script type="module" src="/src/does-not-exist.ts"></script>');
    expect(out).toContain('<script type="module" src="./core.ts"></script>');

    // Traversal inside ../src is never rewritten.
    const evil = '<script type="module" src="../src/../../package.json"></script>';
    expect(rewriteWorkbenchHtml(evil, repo, 'render')).toBe(evil);

    // workbenchTarget rejects /wb/src/...; workbenchSrcTarget resolves it only with a /wb/<pkg>/ Referer.
    expect(workbenchTarget(repo, '/wb/src/post/workbench.ts')).toBeUndefined();
    expect(workbenchSrcTarget(repo, '/wb/src/post/workbench.ts', undefined)).toBeUndefined();
    expect(
      workbenchSrcTarget(repo, '/wb/src/post/workbench.ts', 'http://localhost:5173/r/alder'),
    ).toBeUndefined();
    expect(
      workbenchSrcTarget(
        repo,
        '/wb/src/post/workbench.ts',
        'http://localhost:5173/wb/src/post/workbench.ts',
      ),
    ).toBeUndefined();
    expect(
      workbenchSrcTarget(
        repo,
        '/wb/src/post/workbench.ts?import',
        'http://localhost:5173/wb/render/post.html',
      ),
    ).toBe(`/@fs${join(repo, 'packages/render/src/post/workbench.ts')}?import`);

    // Traversal, backslashes, and NUL bytes in /wb/src/ are blocked.
    for (const bad of [
      '/wb/src/%2e%2e/package.json',
      '/wb/src/%252e%252e/package.json',
      '/wb/src/..\\package.json',
      '/wb/src/post/workbench.ts%00.js',
    ]) {
      expect(
        workbenchSrcTarget(repo, bad, 'http://localhost:5173/wb/render/post.html'),
        bad,
      ).toBeUndefined();
    }
  });

  it('transforms workbench HTML through Vite transformIndexHtml and caches under cacheDir (#4982)', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'arcward-wb-html-'));
    try {
      mkdirSync(join(repo, 'packages/render/src/post'), { recursive: true });
      writeFileSync(join(repo, 'packages/render/src/post/workbench.ts'), 'export {};\n');
      writeFileSync(
        join(repo, 'packages/render/workbench/post.html'),
        '<!doctype html><script type="module" src="../src/post/workbench.ts"></script>',
      );

      const calls: Array<{ url: string; html: string; originalUrl?: string }> = [];
      const mw = extractMiddleware(repo, cacheDir, async (url, html, originalUrl) => {
        calls.push({ url, html, originalUrl });
        return `${html}\n<!-- transformed -->`;
      });

      const req = { url: '/wb/render/post.html?scene=noon', method: 'GET' };
      await new Promise<void>((resolveDone, rejectDone) => {
        mw(req, { statusCode: 200, setHeader: () => {}, end: () => {} }, (err) => {
          if (err) rejectDone(err);
          else resolveDone();
        });
      });

      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe(`/@fs${join(repo, 'packages/render/workbench/post.html')}`);
      expect(calls[0]?.originalUrl).toBe('/wb/render/post.html?scene=noon');
      expect(calls[0]?.html).toContain(
        `src="/@fs${join(repo, 'packages/render/src/post/workbench.ts')}"`,
      );
      expect(req.url).toBe(`/@fs${join(cacheDir, 'pages/render/post.html')}?scene=noon`);
      expect(readFileSync(join(cacheDir, 'pages/render/post.html'), 'utf8')).toContain(
        '<!-- transformed -->',
      );

      // Non-page asset queries (?raw) bypass HTML transform and pass directly to /@fs.
      const rawReq = { url: '/wb/render/post.html?raw', method: 'GET' };
      let rawNext = false;
      mw(rawReq, { statusCode: 200, setHeader: () => {}, end: () => {} }, () => {
        rawNext = true;
      });
      expect(rawNext).toBe(true);
      expect(rawReq.url).toBe(`/@fs${join(repo, 'packages/render/workbench/post.html')}?raw`);
      expect(calls).toHaveLength(1);

      // Direct /wb/src/... request with a /wb/render/... Referer maps to packages/render/src/...
      const srcReq = {
        url: '/wb/src/post/workbench.ts',
        method: 'GET',
        headers: { referer: 'http://localhost:5173/wb/render/post.html' },
      };
      let srcNext = false;
      mw(srcReq, { statusCode: 200, setHeader: () => {}, end: () => {} }, () => {
        srcNext = true;
      });
      expect(srcNext).toBe(true);
      expect(srcReq.url).toBe(`/@fs${join(repo, 'packages/render/src/post/workbench.ts')}`);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('discovers and serves apps/web/workbench/<name>/index.html at /wb/<name>/ (#5860)', () => {
    const appRepo = mkdtempSync(join(tmpdir(), 'arcward-app-wb-'));
    const cacheDir = mkdtempSync(join(tmpdir(), 'arcward-app-wb-cache-'));
    try {
      mkdirSync(join(appRepo, 'apps/web/workbench/sculpt'), { recursive: true });
      writeFileSync(
        join(appRepo, 'apps/web/workbench/sculpt/index.html'),
        '<!doctype html><title>Sculpt</title>',
      );
      writeFileSync(join(appRepo, 'apps/web/workbench/sculpt/extra.js'), 'export {};');

      expect(findWorkbenches(appRepo)).toEqual([{ pkg: 'sculpt', file: 'index.html' }]);
      expect(workbenchTarget(appRepo, '/wb/sculpt/extra.js')).toBe(
        `/@fs${join(appRepo, 'apps/web/workbench/sculpt/extra.js')}`,
      );
      expect(workbenchTarget(appRepo, '/wb/sculpt/%2e%2e/package.json')).toBeUndefined();

      const mw = extractMiddleware(appRepo, cacheDir);
      const req = { url: '/wb/sculpt/' };
      let nextCalled = false;
      mw(req, { statusCode: 200, setHeader: () => {}, end: () => {} }, () => {
        nextCalled = true;
      });
      expect(nextCalled).toBe(true);
      expect(req.url).toBe(`/@fs${join(appRepo, 'apps/web/workbench/sculpt/index.html')}`);
    } finally {
      rmSync(appRepo, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

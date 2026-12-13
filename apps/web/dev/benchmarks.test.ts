import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { type Connect, type ResolvedConfig, type ViteDevServer, build as viteBuild } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BENCHMARKS_DATA_CACHE,
  BENCHMARKS_DATA_URL,
  BENCHMARKS_SNAPSHOT_REL,
  benchmarksDataPlugin,
  copyBenchmarksSnapshot,
  resolveBenchmarksSnapshotPath,
} from './benchmarks.ts';

const tmp = mkdtempSync(join(tmpdir(), 'arcward-benchmarks-plugin-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface MockRes extends EventEmitter {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  writableEnded: boolean;
  headersSent: boolean;
  setHeader(name: string, value: string): void;
  end(chunk?: string | Buffer): void;
  write(chunk: string | Buffer): boolean;
  destroy(): void;
}

function createMockRes(): MockRes {
  const ee = new EventEmitter() as MockRes;
  ee.statusCode = 200;
  ee.headers = {};
  ee.body = '';
  ee.writableEnded = false;
  ee.headersSent = false;
  ee.setHeader = (name: string, value: string) => {
    ee.headers[name.toLowerCase()] = value;
  };
  ee.write = (chunk: string | Buffer) => {
    ee.headersSent = true;
    ee.body += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    return true;
  };
  ee.end = (chunk?: string | Buffer) => {
    if (chunk) ee.write(chunk);
    ee.headersSent = true;
    ee.writableEnded = true;
    ee.emit('finish');
  };
  ee.destroy = () => {
    ee.writableEnded = true;
  };
  return ee;
}

function extractMiddleware(repoRoot: string): Connect.NextHandleFunction {
  const plugin = benchmarksDataPlugin(repoRoot);
  let captured: Connect.NextHandleFunction | undefined;
  const fakeServer = {
    middlewares: {
      use(fn: Connect.NextHandleFunction) {
        captured = fn;
      },
    },
  } as unknown as ViteDevServer;
  const hook = plugin.configureServer;
  if (typeof hook === 'function') {
    hook.call({} as never, fakeServer);
  }
  if (!captured) throw new Error('expected benchmarksDataPlugin to register a dev middleware');
  return captured;
}

describe('benchmarksDataPlugin (#5629)', () => {
  it('resolves the canonical snapshot path and copies it on build', () => {
    const repo = join(tmp, 'repo-copy');
    const outDir = join(tmp, 'dist-copy');
    const snapPath = resolveBenchmarksSnapshotPath(repo);
    expect(snapPath).toBe(join(repo, BENCHMARKS_SNAPSHOT_REL));

    expect(copyBenchmarksSnapshot(repo, outDir)).toBe(false);

    mkdirSync(join(repo, 'docs/perf'), { recursive: true });
    writeFileSync(snapPath, '{"v":1,"ok":true}\n');
    expect(copyBenchmarksSnapshot(repo, outDir)).toBe(true);
    expect(existsSync(join(outDir, 'benchmarks/data.json'))).toBe(true);
    expect(readFileSync(join(outDir, 'benchmarks/data.json'), 'utf8')).toBe('{"v":1,"ok":true}\n');
  });

  it('emits dist/benchmarks/data.json in closeBundle during build mode only', () => {
    const repo = join(tmp, 'repo-hook');
    const outDir = join(tmp, 'dist-hook');
    mkdirSync(join(repo, 'docs/perf'), { recursive: true });
    writeFileSync(resolveBenchmarksSnapshotPath(repo), '{"v":1}');

    const plugin = benchmarksDataPlugin(repo);
    const configResolved = plugin.configResolved;
    const closeBundle = plugin.closeBundle;
    expect(typeof configResolved).toBe('function');
    expect(typeof closeBundle).toBe('function');

    // Serve mode should not copy into dist.
    (configResolved as (c: ResolvedConfig) => void)({
      command: 'serve',
      root: tmp,
      build: { outDir: 'dist-hook' },
    } as ResolvedConfig);
    (closeBundle as () => void)();
    expect(existsSync(join(outDir, 'benchmarks/data.json'))).toBe(false);

    // Build mode copies into dist/benchmarks/data.json.
    (configResolved as (c: ResolvedConfig) => void)({
      command: 'build',
      root: tmp,
      build: { outDir: 'dist-hook' },
    } as ResolvedConfig);
    (closeBundle as () => void)();
    expect(readFileSync(join(outDir, 'benchmarks/data.json'), 'utf8')).toBe('{"v":1}');
  });

  it('serves GET and HEAD with strict security headers, rejects POST with 405, and passes other URLs through', async () => {
    const repo = join(tmp, 'repo-serve');
    const payload = '{"v":1,"generatedAt":"2026-12-13T18:00:00.000Z"}';
    mkdirSync(join(repo, 'docs/perf'), { recursive: true });
    writeFileSync(resolveBenchmarksSnapshotPath(repo), payload);

    const mw = extractMiddleware(repo);

    // Pass-through for unrelated paths.
    let nextCalled = false;
    mw(
      { url: '/benchmarks/', method: 'GET' } as IncomingMessage,
      createMockRes() as unknown as ServerResponse,
      () => {
        nextCalled = true;
      },
    );
    expect(nextCalled).toBe(true);

    // GET /benchmarks/data.json?v=1
    const getRes = createMockRes();
    await new Promise<void>((resolveDone) => {
      getRes.on('finish', resolveDone);
      mw(
        { url: `${BENCHMARKS_DATA_URL}?v=1`, method: 'GET' } as IncomingMessage,
        getRes as unknown as ServerResponse,
        () => {},
      );
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(getRes.headers['cache-control']).toBe(BENCHMARKS_DATA_CACHE);
    expect(getRes.headers['x-content-type-options']).toBe('nosniff');
    expect(getRes.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(getRes.body).toBe(payload);

    // HEAD /benchmarks/data.json
    const headRes = createMockRes();
    mw(
      { url: BENCHMARKS_DATA_URL, method: 'HEAD' } as IncomingMessage,
      headRes as unknown as ServerResponse,
      () => {},
    );
    expect(headRes.statusCode).toBe(200);
    expect(headRes.headers['content-length']).toBe(String(Buffer.byteLength(payload)));
    expect(headRes.body).toBe('');

    // POST -> 405
    const postRes = createMockRes();
    mw(
      { url: BENCHMARKS_DATA_URL, method: 'POST' } as IncomingMessage,
      postRes as unknown as ServerResponse,
      () => {},
    );
    expect(postRes.statusCode).toBe(405);
    expect(postRes.headers.allow).toBe('GET, HEAD');
  });

  it('returns 404 JSON when snapshot file is missing', () => {
    const repo = join(tmp, 'repo-missing');
    const mw = extractMiddleware(repo);
    const res = createMockRes();
    mw(
      { url: BENCHMARKS_DATA_URL, method: 'GET' } as IncomingMessage,
      res as unknown as ServerResponse,
      () => {},
    );
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(JSON.parse(res.body)).toEqual({ error: 'benchmarks snapshot not found' });
  });

  it('enforces strict CSP, zero innerHTML, zero engine imports, accessibility media queries, and <= 25 kB gz production bundle', async () => {
    const webRoot = resolve(import.meta.dirname, '..');
    const htmlPath = join(webRoot, 'benchmarks/index.html');
    const html = readFileSync(htmlPath, 'utf8');

    // Only one external module <script> tag; zero inline script bodies.
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.[1]).toContain('type="module"');
    expect(scripts[0]?.[1]).toContain('src="/src/benchmarks/entry.ts"');
    expect((scripts[0]?.[2] ?? '').trim()).toBe('');

    // Required accessibility & UI house style media queries and tokens.
    expect(html).toContain('--aw-accent: #ffc872');
    expect(html).toContain('prefers-contrast: more');
    expect(html).toContain('forced-colors: active');
    expect(html).toContain('prefers-reduced-motion: reduce');
    expect(html).toContain('prefers-reduced-transparency: reduce');
    expect(html).toContain('pointer: coarse');
    expect(html).not.toMatch(/!\s*important\b/i);
    expect(html).not.toContain('aw-ui');

    // Zero innerHTML/outerHTML/insertAdjacentHTML and zero game-engine imports across src/benchmarks/*.ts.
    const srcDir = join(webRoot, 'src/benchmarks');
    const runtimeFiles = readdirSync(srcDir).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(runtimeFiles.length).toBeGreaterThanOrEqual(7);

    for (const file of runtimeFiles) {
      const code = readFileSync(join(srcDir, file), 'utf8');
      expect(code, `${file} must not use unsafe HTML sinks`).not.toMatch(
        /\.\s*(?:innerHTML|outerHTML)\b|\.\s*insertAdjacentHTML\s*\(/,
      );
      expect(code, `${file} must not import @arcward/* or app.ts`).not.toMatch(
        /from\s+['"](?:@arcward\/|\.\.\/app(?:\.ts)?)/,
      );
    }

    // Build standalone /benchmarks entry and verify actual HTML + CSS + JS gzip <= 25 kB.
    const outDir = join(tmp, 'dist-bundle-budget');
    await viteBuild({
      configFile: false,
      root: webRoot,
      logLevel: 'silent',
      build: {
        outDir,
        emptyOutDir: true,
        copyPublicDir: false,
        target: 'es2023',
        rolldownOptions: {
          input: { benchmarks: htmlPath },
        },
      },
    });

    const collectFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectFiles(full));
        else if (entry.isFile() && /\.(?:html|js|css)$/.test(entry.name)) out.push(full);
      }
      return out;
    };

    const emitted = collectFiles(outDir);
    expect(emitted.some((f) => f.endsWith('benchmarks/index.html'))).toBe(true);
    expect(emitted.some((f) => f.endsWith('.js'))).toBe(true);
    const totalGzip = emitted.reduce((sum, f) => sum + gzipSync(readFileSync(f)).byteLength, 0);
    expect(totalGzip).toBeLessThanOrEqual(25_000);
  });
});

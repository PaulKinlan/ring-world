// Node unit tests for Design 69 Wave 37 static changelog compiler (`apps/web/scripts/build-changelog.mjs`)
// and Vite dev/build plugin (`apps/web/dev/changelog.ts`, Closes #5626).
// Loads Node builtins via `process.getBuiltinModule` so `@arcward/web` `tsconfig.json` keeps pure browser DOM types.
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';

function getBuiltin<T>(specifier: string): T {
  const proc = (
    globalThis as unknown as { process?: { getBuiltinModule?: (id: string) => unknown } }
  ).process;
  const mod = proc?.getBuiltinModule?.(specifier);
  if (!mod) throw new Error(`Expected Node builtin ${specifier}`);
  return mod as T;
}

interface NodeFs {
  existsSync(path: string): boolean;
  mkdirSync(path: string, opts?: { recursive?: boolean }): void;
  mkdtempSync(prefix: string): string;
  readFileSync(path: string, encoding: 'utf8'): string;
  rmSync(path: string, opts?: { recursive?: boolean; force?: boolean }): void;
  writeFileSync(path: string, data: string, encoding: 'utf8'): void;
}
interface NodePath {
  join(...parts: string[]): string;
  resolve(...parts: string[]): string;
}
interface NodeOs {
  tmpdir(): string;
}
interface NodeUrl {
  fileURLToPath(url: string): string;
}
interface NodeZlib {
  gzipSync(data: string): Uint8Array;
}

const fs = getBuiltin<NodeFs>('node:fs');
const path = getBuiltin<NodePath>('node:path');
const os = getBuiltin<NodeOs>('node:os');
const urlMod = getBuiltin<NodeUrl>('node:url');
const zlib = getBuiltin<NodeZlib>('node:zlib');

const THIS_DIR = path.resolve(urlMod.fileURLToPath(import.meta.url), '..');
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..');
const BUILD_CHANGELOG_URL = new URL('../../scripts/build-changelog.mjs', import.meta.url).href;
const DEV_CHANGELOG_URL = new URL('../../dev/changelog.ts', import.meta.url).href;

interface ParsedEntry {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly tryUrl?: string;
  readonly tryLabel?: string;
  readonly highlights: readonly string[];
  readonly milestone?: string;
  readonly prs?: readonly number[];
  readonly bodyHtml: string;
}

interface BuildArtifacts {
  readonly html: string;
  readonly xml: string;
  readonly json: string;
  readonly entries: readonly ParsedEntry[];
}

interface BuildDistResult {
  readonly count: number;
  readonly htmlBytes: number;
  readonly xmlBytes: number;
  readonly jsonBytes: number;
}

interface ChangelogBuilderModule {
  validateTryUrl(rawUrl: string): string;
  parseChangelogEntry(rawMarkdown: string, fileName?: string): ParsedEntry;
  renderSafeMarkdown(markdown: string): string;
  buildChangelogArtifacts(repoRoot: string): BuildArtifacts;
  writeChangelogDist(repoRoot: string, distDir: string): BuildDistResult;
}

type MiddlewareFn = (req: unknown, res: unknown, next: () => void) => Promise<void> | void;

interface ChangelogPluginLike {
  configResolved?: (cfg: { command: string; root: string; build: { outDir: string } }) => void;
  configureServer?: (server: { middlewares: { use(fn: MiddlewareFn): void } }) => void;
  closeBundle?: () => Promise<void> | void;
}

interface DevChangelogModule {
  resolveChangelogRoute(url: string): 'html' | 'xml' | 'json' | null;
  changelogPlugin(repoRoot: string): ChangelogPluginLike;
}

async function loadBuilder(): Promise<ChangelogBuilderModule> {
  return (await import(BUILD_CHANGELOG_URL)) as ChangelogBuilderModule;
}

async function loadDevPlugin(): Promise<DevChangelogModule> {
  return (await import(DEV_CHANGELOG_URL)) as DevChangelogModule;
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcward-changelog-test-'));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'docs', 'changelog'), { recursive: true });
  return dir;
}

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

function makeFakeReqRes(method: string, url: string) {
  const headers = new Map<string, string>();
  let endedBody = '';
  let nextCalled = false;
  const req = { method, url };
  const res = {
    statusCode: 200,
    setHeader(k: string, v: string) {
      headers.set(k.toLowerCase(), v);
    },
    end(chunk?: string) {
      if (typeof chunk === 'string') endedBody += chunk;
    },
  };
  return {
    req,
    res,
    headers,
    getBody: () => endedBody,
    getNextCalled: () => nextCalled,
    next: () => {
      nextCalled = true;
    },
  };
}

describe('public changelog static compiler & Vite plugin (#5626)', () => {
  it('validates strict frontmatter fields, calendar dates, and filename parity', async () => {
    const { parseChangelogEntry } = await loadBuilder();

    const valid = parseChangelogEntry(
      `---
id: 2026-12-12-calm-arch
date: 2026-12-12
title: "Calmer orbital skies"
summary: "Default views frame the curved ring arch cleanly."
category: visuals
tryUrl: "/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38"
tryLabel: "Stand on the overlook"
highlights:
  - "Clearer horizon lighting"
  - "Instant quality presets"
milestone: "M3"
prs: [5374, 5409]
---

Explore **clean skies** with \`?flags=atmo-hifi\` or visit [today's ring](/day/today).
`,
      '2026-12-12-calm-arch.md',
    );
    expect(valid.id).toBe('2026-12-12-calm-arch');
    expect(valid.prs).toEqual([5374, 5409]);
    expect(valid.highlights).toEqual(['Clearer horizon lighting', 'Instant quality presets']);
    expect(valid.bodyHtml).toContain('<strong>clean skies</strong>');
    expect(valid.bodyHtml).toContain('<code>?flags=atmo-hifi</code>');
    expect(valid.bodyHtml).toContain('<a href="/day/today">today&#39;s ring</a>');

    // Mismatched filename vs id
    expect(() =>
      parseChangelogEntry(
        `---
id: 2026-12-12-other
date: 2026-12-12
title: "Title"
summary: "Summary"
category: world
---
Body.`,
        '2026-12-12-different.md',
      ),
    ).toThrow();

    // Impossible calendar date
    expect(() =>
      parseChangelogEntry(
        `---
id: 2026-02-30-bad-date
date: 2026-02-30
title: "Bad date"
summary: "Summary"
category: world
---
Body.`,
        '2026-02-30-bad-date.md',
      ),
    ).toThrow();

    // Unsupported category
    expect(() =>
      parseChangelogEntry(
        `---
id: 2026-12-12-bad-cat
date: 2026-12-12
title: "Bad cat"
summary: "Summary"
category: internal
---
Body.`,
        '2026-12-12-bad-cat.md',
      ),
    ).toThrow();

    // Prototype pollution key blocked
    expect(() =>
      parseChangelogEntry(
        `---
id: 2026-12-12-proto
date: 2026-12-12
title: "Proto"
summary: "Summary"
category: world
__proto__: polluted
---
Body.`,
        '2026-12-12-proto.md',
      ),
    ).toThrow();
  });

  it('rejects XSS, traversal, cross-origin, and control-char tryUrl values', async () => {
    const { validateTryUrl } = await loadBuilder();

    for (const ok of [
      '/',
      '/?flags=ecology,fauna',
      '/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38',
      '/w/amber',
      '/day',
      '/day/today',
      '/bench/phone/',
    ]) {
      expect(validateTryUrl(ok)).toBe(ok);
    }

    for (const bad of [
      '',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '//evil.example/ring',
      '/\\evil.example/ring',
      'https://evil.example/ring',
      '/r/../admin',
      '/r/%2e%2e/admin',
      '/admin',
      '/_/errors',
      '/day/today\nHeader: evil',
      '/r/test\u0000',
    ]) {
      expect(() => validateTryUrl(bad), bad).toThrow(/tryUrl/i);
    }
  });

  it('escapes raw HTML/XML across metadata and body and blocks unsafe Markdown link URIs', async () => {
    const { buildChangelogArtifacts, renderSafeMarkdown } = await loadBuilder();

    const rendered = renderSafeMarkdown(
      `Intro <script>alert(1)</script> & [bad](javascript:alert(1)) & [data](data:text/html,x) & [ok](/day/today).

<img src=x onerror=alert(1)>

- Bullet **one** with \`<code>\`
`,
    );
    expect(rendered).not.toContain('<script>');
    expect(rendered).not.toContain('<img');
    expect(rendered).not.toContain('javascript:');
    expect(rendered).not.toContain('data:text/html');
    expect(rendered).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered).toContain('<a href="/day/today">ok</a>');
    expect(rendered).toContain('<code>&lt;code&gt;</code>');

    const root = makeTempRepo();
    fs.writeFileSync(
      path.join(root, 'docs', 'changelog', '2026-12-12-xss-probe.md'),
      `---
id: 2026-12-12-xss-probe
date: 2026-12-12
title: "Skies <script> & Dawn"
summary: "Checks escaping <img src=x onerror=1> in RSS and HTML."
category: visuals
tryUrl: "/?flags=ecology,fauna"
highlights:
  - "Escapes & < > quotes in badges"
---

Body <svg onload=alert(1)> text.
`,
      'utf8',
    );

    const out = buildChangelogArtifacts(root);
    expect(/<script\b/i.test(out.html)).toBe(false);
    expect(/<img\b/i.test(out.html)).toBe(false);
    expect(/<svg\b/i.test(out.html)).toBe(false);
    expect(/<[^>]*\son[a-z]+\s*=/i.test(out.html)).toBe(false);
    expect(out.html).toContain('Skies &lt;script&gt; &amp; Dawn');
    expect(out.html).toContain('&lt;img src=x onerror=1&gt;');
    expect(out.html).toContain('&lt;svg onload=alert(1)&gt;');
    expect(out.xml).toContain('Skies &lt;script&gt; &amp; Dawn');
    expect(out.xml).not.toContain('<script>');
    expect(out.xml).not.toContain('<svg');
  });

  it('compiles all real docs/changelog/*.md entries deterministically under byte budgets with full Design 67 a11y', async () => {
    const { buildChangelogArtifacts } = await loadBuilder();

    const outA = buildChangelogArtifacts(REPO_ROOT);
    const outB = buildChangelogArtifacts(REPO_ROOT);

    expect(outA.entries.length).toBeGreaterThanOrEqual(6);
    expect(outA.html).toBe(outB.html);
    expect(outA.xml).toBe(outB.xml);
    expect(outA.json).toBe(outB.json);

    // Reverse chronological deterministic order
    for (let i = 1; i < outA.entries.length; i++) {
      const prev = outA.entries[i - 1];
      const curr = outA.entries[i];
      if (!prev || !curr) continue;
      expect(prev.date >= curr.date).toBe(true);
    }

    // Strict zero-JS + byte budgets (Design 69 §2.2)
    expect(/<script\b/i.test(outA.html)).toBe(false);
    expect(/<[^>]*\son[a-z]+\s*=/i.test(outA.html)).toBe(false);
    expect(utf8ByteLength(outA.html)).toBeLessThanOrEqual(48 * 1024);
    expect(zlib.gzipSync(outA.html).byteLength).toBeLessThanOrEqual(14 * 1024);
    expect(utf8ByteLength(outA.xml)).toBeLessThanOrEqual(64 * 1024);
    expect(utf8ByteLength(outA.json)).toBeLessThanOrEqual(64 * 1024);

    // Accessibility & UI House Style (Design 67 & Design 69)
    expect(outA.html).toContain('--aw-accent:#ffc872');
    expect(outA.html).toContain('prefers-contrast:more');
    expect(outA.html).toContain('forced-colors:active');
    expect(outA.html).toContain('prefers-reduced-motion:reduce');
    expect(outA.html).toContain('min-height:44px');
    expect(outA.html).toContain(':focus-visible');
    expect(outA.html).toContain('href="#main"');
    expect(outA.html).toContain('<main id="main"');
    expect((outA.html.match(/<h1\b/gi) ?? []).length).toBe(1);
    expect(outA.html).toContain(
      '<link rel="alternate" type="application/rss+xml" title="Arcward Changelog RSS" href="/changelog.xml">',
    );
    expect(outA.html).toContain(
      '<link rel="alternate" type="application/json" title="Arcward Changelog JSON" href="/changelog.json">',
    );
    expect(outA.html).toContain('href="/"');
    expect(outA.html).toContain('href="/benchmarks"');

    // Valid RSS 2.0 + JSON v1 schema
    expect(outA.xml).toContain('<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">');
    expect(outA.xml).toContain(
      '<atom:link href="https://arcward.app/changelog.xml" rel="self" type="application/rss+xml" />',
    );
    expect(outA.xml).toContain('<guid isPermaLink="true">');
    expect(outA.xml).toContain('<pubDate>');

    const parsedJson = JSON.parse(outA.json) as {
      v: number;
      siteUrl: string;
      feedUrl: string;
      rssUrl: string;
      entries: Array<{ id: string; url: string; bodyHtml: string }>;
    };
    expect(parsedJson.v).toBe(1);
    expect(parsedJson.siteUrl).toBe('https://arcward.app');
    expect(parsedJson.feedUrl).toBe('https://arcward.app/changelog.json');
    expect(parsedJson.rssUrl).toBe('https://arcward.app/changelog.xml');
    expect(parsedJson.entries.length).toBe(outA.entries.length);
    for (const item of parsedJson.entries) {
      expect(item.url).toBe(`https://arcward.app/changelog#${item.id}`);
      expect(typeof item.bodyHtml).toBe('string');
    }
  });

  it('meets Design 69 compile speed budget (< 50 ms real budget for 100 entries, 10x CI guard)', async () => {
    const { buildChangelogArtifacts } = await loadBuilder();
    const root = makeTempRepo();

    for (let i = 0; i < 100; i++) {
      const day = String((i % 28) + 1).padStart(2, '0');
      const month = String((Math.floor(i / 28) % 12) + 1).padStart(2, '0');
      const slug = `2026-${month}-${day}-entry-${String(i).padStart(3, '0')}`;
      fs.writeFileSync(
        path.join(root, 'docs', 'changelog', `${slug}.md`),
        `---
id: ${slug}
date: 2026-${month}-${day}
title: "Release milestone ${i}"
summary: "Player-facing improvements in iteration ${i}."
category: visuals
tryUrl: "/day/today"
highlights:
  - "Highlight A for ${i}"
  - "Highlight B for ${i}"
---

Short description paragraph for entry ${i}.
`,
        'utf8',
      );
    }

    const measurement = await measureBudget(() => {
      const out = buildChangelogArtifacts(root);
      expect(out.entries).toHaveLength(100);
    });
    expect(measurement.normalisedMs).toBeLessThan(50 * 10);
  });

  it('serves /changelog, /changelog.xml, and /changelog.json in Vite dev and writes static artifacts on build', async () => {
    const { writeChangelogDist } = await loadBuilder();
    const { changelogPlugin, resolveChangelogRoute } = await loadDevPlugin();

    const distRoot = makeTempRepo();
    const written = writeChangelogDist(REPO_ROOT, distRoot);
    expect(written.count).toBeGreaterThanOrEqual(6);
    expect(fs.existsSync(path.join(distRoot, 'changelog', 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(distRoot, 'changelog.xml'))).toBe(true);
    expect(fs.existsSync(path.join(distRoot, 'changelog.json'))).toBe(true);
    expect(fs.readFileSync(path.join(distRoot, 'changelog', 'index.html'), 'utf8')).not.toMatch(
      /<script\b/i,
    );

    expect(resolveChangelogRoute('/changelog')).toBe('html');
    expect(resolveChangelogRoute('/changelog/?ref=help')).toBe('html');
    expect(resolveChangelogRoute('/changelog.xml')).toBe('xml');
    expect(resolveChangelogRoute('/changelog.json')).toBe('json');
    expect(resolveChangelogRoute('/')).toBeNull();

    const plugin = changelogPlugin(REPO_ROOT);
    let capturedMiddleware: MiddlewareFn | undefined;
    plugin.configureServer?.({
      middlewares: {
        use(fn: MiddlewareFn) {
          capturedMiddleware = fn;
        },
      },
    });
    expect(capturedMiddleware).toBeDefined();
    if (!capturedMiddleware) return;

    const htmlCall = makeFakeReqRes('GET', '/changelog');
    await capturedMiddleware(htmlCall.req, htmlCall.res, htmlCall.next);
    expect(htmlCall.getNextCalled()).toBe(false);
    expect(htmlCall.res.statusCode).toBe(200);
    expect(htmlCall.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(htmlCall.getBody()).toContain('<!doctype html>');

    const xmlCall = makeFakeReqRes('GET', '/changelog.xml');
    await capturedMiddleware(xmlCall.req, xmlCall.res, xmlCall.next);
    expect(xmlCall.res.statusCode).toBe(200);
    expect(xmlCall.headers.get('content-type')).toBe('application/rss+xml; charset=utf-8');
    expect(xmlCall.getBody()).toContain('<rss version="2.0"');

    const jsonCall = makeFakeReqRes('HEAD', '/changelog.json');
    await capturedMiddleware(jsonCall.req, jsonCall.res, jsonCall.next);
    expect(jsonCall.res.statusCode).toBe(200);
    expect(jsonCall.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(jsonCall.getBody()).toBe('');

    const postCall = makeFakeReqRes('POST', '/changelog');
    await capturedMiddleware(postCall.req, postCall.res, postCall.next);
    expect(postCall.res.statusCode).toBe(405);

    const otherCall = makeFakeReqRes('GET', '/r/amber');
    await capturedMiddleware(otherCall.req, otherCall.res, otherCall.next);
    expect(otherCall.getNextCalled()).toBe(true);

    const outDir = path.join(makeTempRepo(), 'dist-out');
    plugin.configResolved?.({ command: 'build', root: REPO_ROOT, build: { outDir } });
    await plugin.closeBundle?.();
    expect(fs.existsSync(path.join(outDir, 'changelog', 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'changelog.xml'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'changelog.json'))).toBe(true);
  });
});

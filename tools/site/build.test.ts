// Node built-in test suite verifying Arcward's static GitHub Pages generator and docs/ output.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSiteFiles, verifyCommittedSite } from './build.ts';
import { isSafeTryUrl, parseChangelogEntries, stripMarkdownInline } from './parse-docs.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LOCAL_PATH_LEAK_RE = new RegExp(
  [
    `${'/'}Us${'ers/'}`,
    `${'\\.'}ge${'mini'}`,
    `je${'tski'}`,
    `${'/'}br${'ain/'}`,
    `work${'trees/'}`,
  ].join('|'),
  'i',
);

test('buildSiteFiles is deterministic and emits all expected pages', () => {
  const runA = buildSiteFiles(REPO_ROOT);
  const runB = buildSiteFiles(REPO_ROOT);
  const expectedFiles = [
    'docs/site.css',
    'docs/index.html',
    'docs/architecture/index.html',
    'docs/research/index.html',
    'docs/changelog/index.html',
  ];

  assert.deepEqual([...runA.files.keys()], expectedFiles);
  assert.ok(runA.designDocCount >= 60, `expected >= 60 design docs, got ${runA.designDocCount}`);
  assert.ok(
    runA.changelogCount >= 5,
    `expected >= 5 changelog entries, got ${runA.changelogCount}`,
  );

  for (const [rel, contentA] of runA.files) {
    assert.equal(contentA, runB.files.get(rel), `${rel} must be byte-identical across runs`);
    assert.equal(
      LOCAL_PATH_LEAK_RE.test(contentA),
      false,
      `${rel} must never contain local filesystem paths`,
    );
  }
});

test('every generated HTML page has zero scripts, zero inline styles, valid semantics, and zero broken relative links', () => {
  const { files } = buildSiteFiles(REPO_ROOT);
  const htmlFiles = [...files.entries()].filter(([rel]) => rel.endsWith('.html'));
  assert.equal(htmlFiles.length, 4);

  const attrRe = /\b(?:href|src)="([^"]+)"/g;
  const eventHandlerRe = /\bon[a-z]+\s*=/i;

  for (const [rel, html] of htmlFiles) {
    assert.ok(html.startsWith('<!doctype html>\n'), `${rel}: missing doctype`);
    assert.equal(/<script\b/i.test(html), false, `${rel}: must contain zero <script> tags`);
    assert.equal(
      eventHandlerRe.test(html),
      false,
      `${rel}: must contain zero inline event handlers`,
    );
    assert.equal(/\sstyle="/i.test(html), false, `${rel}: must avoid inline style attributes`);

    const h1Count = (html.match(/<h1\b/gi) ?? []).length;
    assert.equal(h1Count, 1, `${rel}: must contain exactly one <h1>, found ${h1Count}`);
    assert.ok(html.includes('href="#main"'), `${rel}: missing skip link`);
    assert.ok(html.includes('<main id="main">'), `${rel}: missing <main id="main">`);
    assert.ok(html.includes('aria-current="page"'), `${rel}: missing active nav aria-current`);

    const pageDirAbs = dirname(join(REPO_ROOT, rel));
    for (const m of html.matchAll(attrRe)) {
      const target = m[1] ?? '';
      assert.equal(
        /(?:^|[/.])decisions\/?$/i.test(target),
        false,
        `${rel}: must not link to retired /decisions/ GitHub Pages route ('${target}')`,
      );
      if (!target || target.startsWith('#') || target.startsWith('https://')) continue;
      assert.equal(
        target.startsWith('/'),
        false,
        `${rel}: root-absolute URL '${target}' breaks GitHub Pages /ring-world/ subpath`,
      );
      const cleanPath = target.split('#')[0]?.split('?')[0] ?? '';
      if (!cleanPath) continue;
      const resolvedTarget = resolve(pageDirAbs, cleanPath);
      const existsDirectly = existsSync(resolvedTarget);
      const existsIndex = existsSync(join(resolvedTarget, 'index.html'));
      assert.ok(
        existsDirectly || existsIndex,
        `${rel}: broken relative reference '${target}' (resolved ${resolvedTarget})`,
      );
    }
  }
});

test('docs/site-assets images exist, stay under 450 kB, and are documented in README.md', () => {
  const readmePath = join(REPO_ROOT, 'docs', 'site-assets', 'README.md');
  assert.ok(existsSync(readmePath), 'docs/site-assets/README.md must exist');
  const readme = readFileSync(readmePath, 'utf8');
  assert.equal(
    LOCAL_PATH_LEAK_RE.test(readme),
    false,
    'docs/site-assets/README.md must not leak local paths',
  );

  for (const name of ['hero-ringworld.jpg', 'architecture-plate.jpg', 'research-lattice.jpg']) {
    const abs = join(REPO_ROOT, 'docs', 'site-assets', name);
    assert.ok(existsSync(abs), `missing asset docs/site-assets/${name}`);
    const bytes = statSync(abs).size;
    assert.ok(bytes > 10_000, `docs/site-assets/${name} unexpectedly small (${bytes} B)`);
    assert.ok(bytes < 450_000, `docs/site-assets/${name} exceeds 450 kB budget (${bytes} B)`);
    assert.ok(readme.includes(name), `docs/site-assets/README.md must document ${name}`);
  }
});

test('retired /decisions/ static page and .nojekyll are absent while markdown ADRs and valid CSS remain intact', () => {
  assert.equal(
    existsSync(join(REPO_ROOT, 'docs', '.nojekyll')),
    false,
    'docs/.nojekyll must remain absent (#6223, #6431)',
  );
  assert.equal(
    existsSync(join(REPO_ROOT, 'docs', 'decisions', 'index.html')),
    false,
    'docs/decisions/index.html must not be published on GitHub Pages',
  );
  assert.ok(
    existsSync(join(REPO_ROOT, 'docs', 'decisions', '2026-12-13-github-pages-static-homepage.md')),
    'existing docs/decisions/*.md records must remain in git',
  );
  assert.ok(
    existsSync(
      join(REPO_ROOT, 'docs', 'decisions', '2026-12-13-drop-decisions-from-github-pages.md'),
    ),
    'accepted drop-decisions ADR must exist in docs/decisions/',
  );

  const css = readFileSync(join(REPO_ROOT, 'docs', 'site.css'), 'utf8');
  assert.ok(
    css.includes('contain-intrinsic-size: auto 420px;'),
    'docs/site.css must use valid contain-intrinsic-size syntax',
  );
  assert.equal(
    css.includes('contain-intrinsic-size: auto none'),
    false,
    'docs/site.css must not contain invalid contain-intrinsic-size: auto none',
  );
  assert.equal(stripMarkdownInline('Use **WebGPU** in [`core`](foo.md)'), 'Use WebGPU in core');
});

test('changelog parser ingests Wave 37 docs/changelog/*.md and rejects unsafe tryUrl values', () => {
  assert.equal(isSafeTryUrl('/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38'), true);
  assert.equal(isSafeTryUrl('/day/today'), true);
  assert.equal(isSafeTryUrl('/bench/phone/'), true);
  assert.equal(isSafeTryUrl('//evil.example/x'), false);
  assert.equal(isSafeTryUrl('javascript:alert(1)'), false);
  assert.equal(isSafeTryUrl('/r/../admin'), false);

  const tmp = mkdtempSync(join(tmpdir(), 'arcward-site-test-'));
  try {
    mkdirSync(join(tmp, 'docs', 'changelog'), { recursive: true });
    writeFileSync(
      join(tmp, 'docs', 'changelog', '2026-12-13-test-entry.md'),
      `---
id: 2026-12-13-test-entry
date: 2026-12-13
title: "Clearer <script> skies"
summary: "Tests safe escaping and changelog ingestion."
category: visuals
tryUrl: "/day/today"
tryLabel: "Visit today"
highlights:
  - "First highlight"
---

Body text.
`,
      'utf8',
    );
    const parsed = parseChangelogEntries(tmp);
    assert.equal(parsed.source, 'docs/changelog');
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]?.title, 'Clearer <script> skies');

    const built = buildSiteFiles(tmp);
    const html = built.files.get('docs/changelog/index.html') ?? '';
    assert.ok(html.includes('Clearer &lt;script&gt; skies'));
    assert.equal(/<script\b/i.test(html), false);

    writeFileSync(
      join(tmp, 'docs', 'changelog', '2026-12-14-bad.md'),
      `---
id: 2026-12-14-bad
date: 2026-12-14
title: "Bad link"
summary: "Should fail."
category: visuals
tryUrl: "https://evil.example/"
---
`,
      'utf8',
    );
    assert.throws(() => parseChangelogEntries(tmp), /unsafe tryUrl/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('committed docs/ static site matches fresh generator output byte-for-byte', () => {
  const diffs = verifyCommittedSite(REPO_ROOT);
  assert.deepEqual(diffs, []);
});

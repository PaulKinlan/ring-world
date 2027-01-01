#!/usr/bin/env node
// Build step for Cloudflare Workers Builds (task deploy-pipeline, docs/ops/cloudflare.md).
// Runs with apps/collector as the working directory, before `wrangler deploy` (main) or
// `wrangler preview` (any other branch). Plain Node, no dependencies, so it works before
// anything is installed.
//
// 1. Installs the pnpm workspace from the repository root. Workers Builds' own install
//    is switched off (build variable SKIP_DEPENDENCY_INSTALL=1): it would run in
//    apps/collector, which has no lockfile of its own and `workspace:` dependencies.
// 2. Builds the web app (`apps/web` `build` script), if it has one.
// 3. If that produced no apps/web/dist/index.html (true until task app-shell adds the
//    build), copies the collector's fixture page there, so the Worker always has assets
//    to serve and the pipeline works from day one.
//
// Locally: `node scripts/build-for-deploy.mjs` does steps 2 and 3, and step 1 only when
// node_modules is missing. Set ARCWARD_FORCE_INSTALL=1 to force it.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFabricSource } from './fabric-source.mjs';

const collectorDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(collectorDir, '..', '..');
const webDist = join(repoRoot, 'apps', 'web', 'dist');
const fixtures = join(collectorDir, 'fixtures');
const PRIVATE_SOURCEMAP_DIR = '__sourcemaps__';
const BUILD_META_FILENAME = '__build-meta.json';
export const EARLY_HINTS_FILENAME = '__early-hints.json';
export const HEADERS_FILENAME = '_headers';
export const MAX_EARLY_HINTS = 16;
export const MAX_DICTIONARY_HEADER_RULES = 50;
const GITHUB_COMMIT_BASE_URL = 'https://github.com/PaulKinlan/ring-world/commit/';
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const SOURCE_MAPPING_COMMENT_RE = /\r?\n\/\/# sourceMappingURL=[^\r\n]+\.map\s*$/;
const SAFE_EARLY_HINT_PATH_RE = /^\/assets\/[A-Za-z0-9][A-Za-z0-9._/-]*\.(?:js|mjs|css|wasm)$/;
const HASHED_HEX_ASSET_RE = /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]*)-([0-9a-f]{9,64})\.(js|wasm)$/;
const HASHED_VITE_ASSET_RE =
  /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]*)-([A-Za-z0-9_-]{8})\.(js|wasm)$/;
const WORKLET_PREFIX_RE = /(?:^|[-_.])worklet(?:$|[-_.])/i;
const WORKER_PREFIX_RE = /(?:^|[-_.])worker(?:$|[-_.])/i;
const MAX_DICTIONARY_PREFIX_LEN = 128;

function runGit(args, cwd) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (res.status !== 0 || typeof res.stdout !== 'string') return null;
  const trimmed = res.stdout.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolves the hosted commit SHA & build metadata from Cloudflare Workers Builds / CI env vars
 * (falling back to `git rev-parse HEAD`) and writes `distDir/__build-meta.json` so `GET /health`
 * reports the exact deployed commit SHA without mutating any tracked files or `wrangler.jsonc`.
 */
export function writeBuildMeta(distDir, opts = {}) {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? repoRoot;
  const rawCommit =
    opts.commit ??
    env.WORKERS_CI_COMMIT_SHA ??
    env.CF_PAGES_COMMIT_SHA ??
    env.GITHUB_SHA ??
    runGit(['rev-parse', 'HEAD'], cwd);
  const cleanCommit =
    typeof rawCommit === 'string' && COMMIT_SHA_RE.test(rawCommit.trim())
      ? rawCommit.trim().toLowerCase()
      : null;

  const rawBranch =
    opts.branch ??
    env.WORKERS_CI_BRANCH ??
    env.CF_PAGES_BRANCH ??
    env.GITHUB_REF_NAME ??
    runGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  const cleanBranch =
    typeof rawBranch === 'string' && rawBranch.trim() && rawBranch.trim() !== 'HEAD'
      ? rawBranch.trim().slice(0, 128)
      : null;

  const meta = {
    commit: cleanCommit,
    shortCommit: cleanCommit ? cleanCommit.slice(0, 8) : null,
    commitUrl: cleanCommit ? `${GITHUB_COMMIT_BASE_URL}${cleanCommit}` : null,
    branch: cleanBranch,
    builtAt: opts.builtAt ?? new Date().toISOString(),
  };

  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, BUILD_META_FILENAME), `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

/**
 * Moves emitted `.map` files from `distDir` into `distDir/__sourcemaps__/` so the collector
 * Worker can read them via `env.ASSETS` while `router.ts` returns 404 publicly (#37).
 * Strips the trailing `//# sourceMappingURL=` line from `.js`/`.mjs`/`.cjs` bundles without
 * altering preceding line or column numbers.
 */
export function relocateSourceMaps(distDir) {
  const privateRoot = join(distDir, PRIVATE_SOURCEMAP_DIR);
  let moved = 0;

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dir === distDir && entry.name === PRIVATE_SOURCEMAP_DIR) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith('.map')) {
        const rel = relative(distDir, fullPath);
        const target = join(privateRoot, rel);
        mkdirSync(dirname(target), { recursive: true });
        renameSync(fullPath, target);
        moved++;
      } else if (/\.(?:m?js|cjs)$/i.test(entry.name)) {
        const src = readFileSync(fullPath, 'utf8');
        const stripped = src.replace(SOURCE_MAPPING_COMMENT_RE, '');
        if (stripped !== src) {
          writeFileSync(fullPath, stripped);
        }
      }
    }
  }

  if (existsSync(distDir)) walk(distDir);
  return moved;
}

function readHtmlAttr(tag, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

function isSafeEarlyHintPath(href) {
  return (
    typeof href === 'string' &&
    href.length <= 256 &&
    !href.includes('..') &&
    !href.includes('//') &&
    SAFE_EARLY_HINT_PATH_RE.test(href)
  );
}

/**
 * Parses `dist/index.html` for critical boot `<link rel="modulepreload">` and
 * `<link rel="stylesheet">` `/assets/*` references used by Cloudflare 103 Early Hints.
 */
export function extractEarlyHintLinks(htmlText) {
  if (typeof htmlText !== 'string' || htmlText.length === 0) return [];
  const seen = new Set();
  const out = [];
  const linkTags = htmlText.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    if (out.length >= MAX_EARLY_HINTS) break;
    const rel = readHtmlAttr(tag, 'rel').toLowerCase();
    const href = readHtmlAttr(tag, 'href');
    if (!isSafeEarlyHintPath(href) || seen.has(href)) continue;
    if (rel === 'modulepreload') {
      seen.add(href);
      out.push({ href, rel: 'modulepreload', as: 'script', crossorigin: true });
    } else if (rel === 'stylesheet' && href.endsWith('.css')) {
      seen.add(href);
      out.push({ href, rel: 'preload', as: 'style', crossorigin: false });
    }
  }
  return out;
}

/** Writes `distDir/__early-hints.json` from `distDir/index.html`. */
export function writeEarlyHintsManifest(distDir) {
  const indexPath = join(distDir, 'index.html');
  const html = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : '';
  const links = extractEarlyHintLinks(html);
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, EARLY_HINTS_FILENAME), `${JSON.stringify({ links }, null, 2)}\n`);
  return { links };
}

function parseHashedAssetFilename(filename) {
  const pathname = `/assets/${filename}`;
  const match = HASHED_HEX_ASSET_RE.exec(pathname) ?? HASHED_VITE_ASSET_RE.exec(pathname);
  if (!match) return null;
  const prefix = match[1];
  const hash = match[2];
  const ext = match[3];
  if (
    !prefix ||
    prefix.length > MAX_DICTIONARY_PREFIX_LEN ||
    prefix.includes('..') ||
    prefix.endsWith('-') ||
    prefix.endsWith('.') ||
    !/[A-Za-z0-9]/.test(hash)
  ) {
    return null;
  }
  return { prefix, ext };
}

function formatUseAsDictionary(prefix, ext) {
  const pattern = `/assets/${prefix}-*.${ext}`;
  if (ext === 'wasm') return `match="${pattern}"`;
  const dests = WORKLET_PREFIX_RE.test(prefix)
    ? '("script" "worker" "audioworklet")'
    : '("script" "worker")';
  return `match="${pattern}", match-dest=${dests}`;
}

function collectCoreDictionaryRules(distDir) {
  const assetsDir = join(distDir, 'assets');
  if (!existsSync(assetsDir)) return [];

  const bootPaths = new Set();
  const indexPath = join(distDir, 'index.html');
  if (existsSync(indexPath)) {
    const html = readFileSync(indexPath, 'utf8');
    for (const entry of extractEarlyHintLinks(html)) bootPaths.add(entry.href);
    for (const m of html.matchAll(/src\s*=\s*["'](\/assets\/[^"']+)["']/gi)) {
      if (m[1]) bootPaths.add(m[1]);
    }
  }

  const bestByPattern = new Map();
  for (const entry of readdirSync(assetsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const parsed = parseHashedAssetFilename(entry.name);
    if (!parsed) continue;
    const fullPath = join(assetsDir, entry.name);
    const size = statSync(fullPath).size;
    const isBoot = bootPaths.has(`/assets/${entry.name}`);
    const isWasm = parsed.ext === 'wasm';
    const isWorker = WORKER_PREFIX_RE.test(parsed.prefix) || WORKLET_PREFIX_RE.test(parsed.prefix);
    const tier = isBoot ? 3 : isWasm ? 2 : isWorker ? 1 : 0;
    const rulePath = `/assets/${parsed.prefix}-*.${parsed.ext}`;
    const prev = bestByPattern.get(rulePath);
    if (!prev || tier > prev.tier || (tier === prev.tier && size > prev.size)) {
      bestByPattern.set(rulePath, {
        rulePath,
        header: formatUseAsDictionary(parsed.prefix, parsed.ext),
        tier,
        size,
      });
    }
  }

  return [...bestByPattern.values()]
    .sort((a, b) => b.tier - a.tier || b.size - a.size || a.rulePath.localeCompare(b.rulePath))
    .slice(0, MAX_DICTIONARY_HEADER_RULES);
}

/**
 * Generates Cloudflare Workers Static Assets `_headers` rules for `distDir` so static subresources
 * preserve COEP/CORP isolation, MIME hardening, immutable/revalidation Cache-Control, and bounded
 * RFC 9842 `Use-As-Dictionary` rules within Wrangler's 100-rule `_headers` limit.
 */
export function buildStaticHeadersText(distDir, opts = {}) {
  const suffix = opts.isolationMode === 'report-only' ? '-Report-Only' : '';
  const blocks = [
    [
      '/assets/*',
      `  Cross-Origin-Embedder-Policy${suffix}: require-corp`,
      '  Cross-Origin-Resource-Policy: same-origin',
      '  X-Content-Type-Options: nosniff',
      '  Cache-Control: public, max-age=31536000, immutable',
    ].join('\n'),
    ['/assets/surfaces/*.ktx2', '  Content-Type: image/ktx2'].join('\n'),
    ['/assets/models/*.glb', '  Content-Type: model/gltf-binary'].join('\n'),
    ...[
      '/assets/surfaces/manifest.json',
      '/assets/models/manifest.json',
      '/assets/models/fauna/manifest.json',
      '/assets/flora/fronds/manifest.json',
    ].map((manifestPath) =>
      [
        manifestPath,
        '  ! Cache-Control',
        '  Cache-Control: public, max-age=300, must-revalidate',
      ].join('\n'),
    ),
    [
      '/sw.js',
      `  Cross-Origin-Embedder-Policy${suffix}: require-corp`,
      '  Cross-Origin-Resource-Policy: same-origin',
      '  X-Content-Type-Options: nosniff',
      '  Cache-Control: no-cache',
    ].join('\n'),
    [
      '/icon.svg',
      `  Cross-Origin-Embedder-Policy${suffix}: require-corp`,
      '  Cross-Origin-Resource-Policy: same-origin',
      '  X-Content-Type-Options: nosniff',
    ].join('\n'),
    [
      '/manifest.webmanifest',
      `  Cross-Origin-Embedder-Policy${suffix}: require-corp`,
      '  Cross-Origin-Resource-Policy: same-origin',
      '  X-Content-Type-Options: nosniff',
    ].join('\n'),
    [
      '/og/*',
      '  Cross-Origin-Resource-Policy: cross-origin',
      '  X-Content-Type-Options: nosniff',
      '  Cache-Control: public, max-age=31536000, immutable',
    ].join('\n'),
    [
      '/changelog.xml',
      '  Content-Type: application/rss+xml; charset=utf-8',
      '  Cross-Origin-Resource-Policy: cross-origin',
      '  X-Content-Type-Options: nosniff',
      '  Cache-Control: public, max-age=300',
    ].join('\n'),
    [
      '/changelog.json',
      '  Content-Type: application/json; charset=utf-8',
      '  Cross-Origin-Resource-Policy: cross-origin',
      '  X-Content-Type-Options: nosniff',
      '  Cache-Control: public, max-age=300',
    ].join('\n'),
    [
      '/benchmarks/data.json',
      '  Content-Type: application/json; charset=utf-8',
      `  Cross-Origin-Embedder-Policy${suffix}: require-corp`,
      '  Cross-Origin-Resource-Policy: same-origin',
      '  X-Content-Type-Options: nosniff',
      '  Cache-Control: public, max-age=300',
    ].join('\n'),
  ];

  for (const iconPath of [
    '/apple-touch-icon.png',
    '/icon-192.png',
    '/icon-512.png',
    '/favicon-32.png',
  ]) {
    blocks.push(
      [
        iconPath,
        '  Cross-Origin-Resource-Policy: cross-origin',
        '  X-Content-Type-Options: nosniff',
        '  Cache-Control: public, max-age=31536000, immutable',
      ].join('\n'),
    );
  }

  for (const dict of collectCoreDictionaryRules(distDir)) {
    blocks.push([dict.rulePath, `  Use-As-Dictionary: ${dict.header}`].join('\n'));
  }

  return `${blocks.join('\n\n')}\n`;
}

/** Writes `distDir/_headers` for Cloudflare Workers Static Assets. */
export function writeStaticHeadersFile(distDir, opts = {}) {
  const text = buildStaticHeadersText(distDir, opts);
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, HEADERS_FILENAME), text);
  return text;
}

export function prepareWebAssets(distDir) {
  const movedMaps = relocateSourceMaps(distDir);
  const meta = writeBuildMeta(distDir);
  const { links } = writeEarlyHintsManifest(distDir);
  writeStaticHeadersFile(distDir);
  return { movedMaps, meta, links };
}

/** Runs pnpm through Corepack when pnpm itself is not on PATH. */
function pnpm(args, cwd) {
  const tries = [
    ['pnpm', args],
    ['corepack', ['pnpm', ...args]],
  ];
  for (const [cmd, a] of tries) {
    console.log(`> ${cmd} ${a.join(' ')}`);
    const r = spawnSync(cmd, a, { cwd, stdio: 'inherit', env: process.env });
    if (r.error && r.error.code === 'ENOENT') continue;
    if (r.status !== 0) process.exit(r.status ?? 1);
    return;
  }
  console.error('build-for-deploy: neither pnpm nor corepack is available');
  process.exit(1);
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const inCi = Boolean(process.env.WORKERS_CI || process.env.CI);
  if (process.env.ARCWARD_FORCE_INSTALL || inCi || !existsSync(join(repoRoot, 'node_modules'))) {
    pnpm(['install', '--frozen-lockfile'], repoRoot);
  }

  pnpm(['--filter', '@arcward/web', 'run', '--if-present', 'build'], repoRoot);

  if (existsSync(join(webDist, 'index.html'))) {
    const { movedMaps, meta, links } = prepareWebAssets(webDist);
    console.log(
      `build-for-deploy: serving the web app build from apps/web/dist (${movedMaps} source maps relocated to /${PRIVATE_SOURCEMAP_DIR}/, ${links.length} early hints, commit=${meta.shortCommit ?? 'unknown'})`,
    );
    const source = writeFabricSource(repoRoot, webDist, meta.commit);
    console.log(
      source
        ? `build-for-deploy: published ${source.files} source files at /_fabric/source (${source.withheld.length} withheld: ${source.withheld.join(', ') || 'none'})`
        : 'build-for-deploy: no git checkout, so /_fabric offers no source',
    );
  } else {
    mkdirSync(webDist, { recursive: true });
    cpSync(fixtures, webDist, { recursive: true });
    const meta = writeBuildMeta(webDist);
    const { links } = writeEarlyHintsManifest(webDist);
    writeStaticHeadersFile(webDist);
    console.log(
      `build-for-deploy: apps/web has no build yet; serving the collector fixture page (${readdirSync(webDist).join(', ')}, ${links.length} early hints, commit=${meta.shortCommit ?? 'unknown'})`,
    );
  }
}

#!/usr/bin/env node
// Content-addressed R2 upload sync script for public media (`assets/surfaces/`, `assets/models/`)
// and private build sourcemaps (`dist/__sourcemaps__/`) (#5451).
// Safe by default (`--dry-run`): computes deterministic SHA-256 keys and byte/header diffs
// without modifying Cloudflare R2 unless `--upload` (`dryRun: false`) is passed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const collectorDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(collectorDir, '..', '..');

const VALID_BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const VALID_BUILD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function toPosix(p) {
  return sep === '/' ? p : p.split(sep).join('/');
}

function hasControlChars(s) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function validateSafeRelPath(rel) {
  if (typeof rel !== 'string' || !rel || hasControlChars(rel) || rel.includes('\\')) {
    throw new Error(`Invalid relative asset path: "${String(rel)}"`);
  }
  const segs = rel.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) {
    throw new Error(`Path traversal rejected in asset path: "${rel}"`);
  }
}

function validateBuildId(buildId) {
  if (
    typeof buildId !== 'string' ||
    !VALID_BUILD_ID_RE.test(buildId) ||
    buildId === '.' ||
    buildId === '..' ||
    buildId.includes('..')
  ) {
    throw new Error(`Invalid buildId for sourcemaps R2 upload: "${String(buildId)}"`);
  }
}

/**
 * Returns required HTTP metadata headers for public R2 media assets (`CORP: cross-origin` +
 * `ACAO: *` + `immutable` caching for COEP compatibility) or private sourcemaps.
 */
export function r2HeadersForAsset(relPath, mode = 'media') {
  validateSafeRelPath(relPath);
  if (mode === 'sourcemaps') {
    return {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    };
  }
  const lower = relPath.toLowerCase();
  let contentType = 'application/octet-stream';
  if (lower.endsWith('.ktx2')) contentType = 'image/ktx2';
  else if (lower.endsWith('.png')) contentType = 'image/png';
  else if (lower.endsWith('.glb')) contentType = 'model/gltf-binary';
  else if (lower.endsWith('.json')) contentType = 'application/json; charset=utf-8';
  else if (lower.endsWith('.webp')) contentType = 'image/webp';
  else if (lower.endsWith('.svg')) contentType = 'image/svg+xml';

  return {
    'Content-Type': contentType,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
  };
}

function collectFiles(rootDir, filterFn) {
  if (!existsSync(rootDir)) return [];
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        const rel = toPosix(relative(rootDir, abs));
        validateSafeRelPath(rel);
        if (filterFn(rel)) files.push({ absPath: abs, relPath: rel });
      }
    }
  };
  walk(rootDir);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return files;
}

function readExistingManifest(manifestPath) {
  if (!manifestPath || !existsSync(manifestPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.objects &&
      typeof parsed.objects === 'object'
    ) {
      return parsed.objects;
    }
  } catch {
    // Ignore malformed local manifest cache and treat all files as pending upload.
  }
  return {};
}

/**
 * Builds a deterministic SHA-256 content-addressed upload plan for R2 (`media` or `sourcemaps`).
 */
export function planR2Sync(opts = {}) {
  const mode = opts.mode ?? 'media';
  if (mode !== 'media' && mode !== 'sourcemaps') {
    throw new Error(`Unsupported sync mode: "${String(mode)}"`);
  }
  const bucket = opts.bucket ?? (mode === 'media' ? 'arcward-media' : 'arcward-sourcemaps');
  if (typeof bucket !== 'string' || !VALID_BUCKET_RE.test(bucket)) {
    throw new Error(`Invalid R2 bucket name: "${String(bucket)}"`);
  }
  const dryRun = opts.dryRun !== false;
  const existing = opts.existingHashes ?? readExistingManifest(opts.manifestPath);

  const candidates = [];
  if (mode === 'media') {
    const surfacesDir = opts.surfacesDir ?? join(repoRoot, 'assets', 'surfaces');
    const modelsDir = opts.modelsDir ?? join(repoRoot, 'assets', 'models');
    for (const f of collectFiles(surfacesDir, (r) => /\.(?:ktx2|png|json|webp)$/i.test(r))) {
      candidates.push({ prefix: 'surfaces', ...f });
    }
    for (const f of collectFiles(modelsDir, (r) => /\.(?:glb|png|json|webp)$/i.test(r))) {
      candidates.push({ prefix: 'models', ...f });
    }
  } else {
    validateBuildId(opts.buildId);
    const sourcemapsDir =
      opts.sourcemapsDir ?? join(repoRoot, 'apps', 'web', 'dist', '__sourcemaps__');
    for (const f of collectFiles(sourcemapsDir, (r) => r.endsWith('.map'))) {
      candidates.push({ prefix: `sourcemaps/${opts.buildId}`, ...f });
    }
  }

  const items = [];
  const nextObjects = { ...existing };
  for (const c of candidates) {
    const buf = readFileSync(c.absPath);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const key =
      mode === 'media' ? `${c.prefix}/${sha256}/${c.relPath}` : `${c.prefix}/${c.relPath}`;
    const alreadyUploaded = Object.hasOwn(existing, key) && existing[key] === sha256;
    const action = alreadyUploaded ? 'skip' : 'upload';
    nextObjects[key] = sha256;
    items.push({
      key,
      relPath: c.relPath,
      absPath: c.absPath,
      bytes: buf.byteLength,
      sha256,
      action,
      headers: r2HeadersForAsset(c.relPath, mode),
    });
  }

  items.sort((a, b) => a.key.localeCompare(b.key));
  let totalBytes = 0;
  let uploadCount = 0;
  let uploadBytes = 0;
  let skipCount = 0;
  let skipBytes = 0;
  for (const item of items) {
    totalBytes += item.bytes;
    if (item.action === 'upload') {
      uploadCount++;
      uploadBytes += item.bytes;
    } else {
      skipCount++;
      skipBytes += item.bytes;
    }
  }

  return {
    mode,
    bucket,
    dryRun,
    totalFiles: items.length,
    totalBytes,
    uploadCount,
    uploadBytes,
    skipCount,
    skipBytes,
    items,
    nextManifest: {
      version: 1,
      mode,
      bucket,
      updatedAt: new Date().toISOString(),
      objects: nextObjects,
    },
  };
}

function defaultWranglerUpload(bucket, item) {
  const wranglerBin = join(repoRoot, 'node_modules', '.bin', 'wrangler');
  execFileSync(
    wranglerBin,
    [
      'r2',
      'object',
      'put',
      `${bucket}/${item.key}`,
      '--file',
      item.absPath,
      '--content-type',
      item.headers['Content-Type'],
      '--cache-control',
      item.headers['Cache-Control'],
    ],
    { cwd: collectorDir, stdio: 'inherit' },
  );
}

/**
 * Executes an R2 sync plan. With `dryRun: true` (default), performs zero uploads or manifest writes.
 */
export async function runR2Sync(opts = {}) {
  const plan = planR2Sync(opts);
  if (plan.dryRun) return plan;

  const uploadFn = opts.uploadFn ?? defaultWranglerUpload;
  for (const item of plan.items) {
    if (item.action === 'upload') {
      await uploadFn(plan.bucket, item);
    }
  }
  if (opts.manifestPath) {
    mkdirSync(dirname(opts.manifestPath), { recursive: true });
    writeFileSync(opts.manifestPath, `${JSON.stringify(plan.nextManifest, null, 2)}\n`, 'utf8');
  }
  return plan;
}

/** Parses CLI flags for `sync-r2-assets.mjs` (`--dry-run` is default unless `--upload` is passed). */
export function parseSyncArgs(argv) {
  let dryRun = true;
  let mode = 'media';
  let bucket;
  let buildId;
  let manifestPath;
  let surfacesDir;
  let modelsDir;
  let sourcemapsDir;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') dryRun = true;
    else if (a === '--upload') dryRun = false;
    else if (a === '--mode') mode = argv[++i];
    else if (a === '--bucket') bucket = argv[++i];
    else if (a === '--build-id') buildId = argv[++i];
    else if (a === '--manifest') manifestPath = argv[++i];
    else if (a === '--surfaces-dir') surfacesDir = argv[++i];
    else if (a === '--models-dir') modelsDir = argv[++i];
    else if (a === '--sourcemaps-dir') sourcemapsDir = argv[++i];
  }

  return {
    dryRun,
    mode,
    ...(bucket ? { bucket } : {}),
    ...(buildId ? { buildId } : {}),
    ...(manifestPath ? { manifestPath } : {}),
    ...(surfacesDir ? { surfacesDir } : {}),
    ...(modelsDir ? { modelsDir } : {}),
    ...(sourcemapsDir ? { sourcemapsDir } : {}),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseSyncArgs(process.argv.slice(2));
  const plan = await runR2Sync(opts);
  const mb = (n) => `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  console.log(
    `[r2-sync] mode=${plan.mode} bucket=${plan.bucket} dryRun=${plan.dryRun} files=${plan.totalFiles} (${mb(plan.totalBytes)}) upload=${plan.uploadCount} (${mb(plan.uploadBytes)}) skip=${plan.skipCount}`,
  );
}

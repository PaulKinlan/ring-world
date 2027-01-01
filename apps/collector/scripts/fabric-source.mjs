// Writes the source snapshot that `/_fabric/source` and `/_fabric/fork` serve (docs/ops/fabric.md).
// Runs in build-for-deploy.mjs after the web build. Plain Node, no dependencies.
//
//   __fabric/manifest.json   { version, files: { path: sha256 }, bundles, assets: { path: url } }
//   __fabric/bundle-<n>.gz   gzipped JSON { path: { text } | { base64 } }
//
// Files are grouped because the repository has thousands and Workers limits how many assets one
// deploy may hold. `assets` lists binary files the site already serves, so they are not stored twice.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

export const FABRIC_SOURCE_DIR = '__fabric';
export const FABRIC_BUNDLES = 64;

/** Work notes and operational records: not needed to run a copy, and they name accounts. */
const UNPUBLISHED = ['docs/log/', 'docs/ops/', 'docs/questions/', 'docs/reviews/', 'evidence/'];
/** Screenshots and baselines that a running copy does not load. */
const NO_BINARIES = ['docs/', 'demos/', 'tools/'];
const SECRET_RE =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{30,}|\bsk-[A-Za-z0-9_-]{32,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{35}|\bxox[abpr]-[0-9A-Za-z-]{20,}|"d"\s*:\s*"[A-Za-z0-9_-]{43}"/;
const PRIVATE_EMAIL_RE = /[\w.+-]+@(?:gmail|googlemail|icloud|outlook|hotmail)\.com/i;

export const isPublishedPath = (path) => !UNPUBLISHED.some((prefix) => path.startsWith(prefix));

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** The bundle that holds `path`. route.ts makes the same calculation. */
export function fabricBundleOf(path, bundles = FABRIC_BUNDLES) {
  let sum = 0;
  for (let i = 0; i < path.length; i++) sum = (sum * 31 + path.charCodeAt(i)) >>> 0;
  return sum % bundles;
}

function trackedFiles(root) {
  const res = spawnSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return res.status === 0 ? res.stdout.split('\0').filter(Boolean) : null;
}

function readText(data) {
  if (data.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return null;
  }
}

/** URL by content hash for every file already in the web build. */
function servedAssets(distDir) {
  const urls = new Map();
  for (const entry of readdirSync(distDir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const url = `/${relative(distDir, file).split(sep).join('/')}`;
    if (!url.startsWith('/__')) urls.set(sha256(readFileSync(file)), url);
  }
  return urls;
}

/** Returns what was written, or null when `root` is not a git checkout. */
export function writeFabricSource(root, distDir, version) {
  const out = join(distDir, FABRIC_SOURCE_DIR);
  rmSync(out, { recursive: true, force: true });
  const tracked = version ? trackedFiles(root) : null;
  if (!tracked) return null;
  const served = servedAssets(distDir);
  const files = {};
  const assets = {};
  const withheld = [];
  const bundles = Array.from({ length: FABRIC_BUNDLES }, () => ({}));
  for (const path of tracked.filter(isPublishedPath).sort()) {
    const full = join(root, path);
    if (!lstatSync(full, { throwIfNoEntry: false })?.isFile()) continue;
    const data = readFileSync(full);
    const text = readText(data);
    if (text !== null) {
      if (SECRET_RE.test(text) || PRIVATE_EMAIL_RE.test(text)) {
        withheld.push(path);
        continue;
      }
      files[path] = sha256(data);
      bundles[fabricBundleOf(path)][path] = { text };
      continue;
    }
    const url = served.get(sha256(data));
    if (url) assets[path] = url;
    else if (!NO_BINARIES.some((prefix) => path.startsWith(prefix))) {
      bundles[fabricBundleOf(path)][path] = { base64: data.toString('base64') };
    }
  }
  mkdirSync(out, { recursive: true });
  bundles.forEach((bundle, i) => {
    writeFileSync(join(out, `bundle-${i}.gz`), gzipSync(JSON.stringify(bundle)));
  });
  const manifest = { version, files, bundles: FABRIC_BUNDLES, assets };
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest));
  return { files: Object.keys(files).length, assets: Object.keys(assets).length, withheld };
}

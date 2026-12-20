// Forward-only binary media and large-binary guard (#5306).
// Blocks:
//   1. Any new binary media file (.png/.jpg/.jpeg/.webp/.gif/.mp4/.webm/.mov) under `docs/**`
//      outside the frozen legacy allowlist (`binary-evidence-allowlist.json`).
//   2. Any new binary file > 1 MiB outside `assets/**` outside the frozen legacy allowlist
//      (legitimate runtime game assets such as `.glb` and `.ktx2` belong under `assets/**`).
// Pre-existing allowlisted files may stay unchanged or shrink, never grow.
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Maximum permitted size (1 MiB) for a new binary file outside `assets/**`. */
export const MAX_BINARY_BYTES = 1024 * 1024;

/** Lowercase file extensions treated as binary media evidence under `docs/**`. */
export const DOCS_MEDIA_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.mp4',
  '.webm',
  '.mov',
]);

/** Lowercase file extensions always treated as binary without content sniffing. */
const KNOWN_BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  ...DOCS_MEDIA_EXTENSIONS,
  '.7z',
  '.a',
  '.aac',
  '.bin',
  '.bmp',
  '.bz2',
  '.db',
  '.dll',
  '.dylib',
  '.exe',
  '.flac',
  '.glb',
  '.gz',
  '.ico',
  '.ktx2',
  '.m4a',
  '.mp3',
  '.o',
  '.ogg',
  '.otf',
  '.pdf',
  '.psd',
  '.so',
  '.sqlite',
  '.tar',
  '.tif',
  '.tiff',
  '.ttf',
  '.wasm',
  '.wav',
  '.woff',
  '.woff2',
  '.xz',
  '.zip',
]);

const SKIP_WALK_DIRS = new Set([
  '.git',
  '.logs',
  '.turbo',
  '.wrangler',
  'coverage',
  'dist',
  'node_modules',
]);

const BINARY_SNIFF_BYTES = 8192;
const EVIDENCE_DOC = 'docs/ops/evidence-hosting.md';
const UPLOAD_HELPER = 'node tools/check/src/upload-evidence-cli.ts';

export interface BinaryEvidenceAllowlist {
  readonly frozenOn: string;
  readonly docsMedia: readonly string[];
  readonly largeBinaries: Readonly<Record<string, number>>;
}

interface BinaryEvidenceOptions {
  /** Override the 1 MiB threshold for new binaries outside `assets/**` (primarily for unit tests). */
  readonly maxBinaryBytes?: number;
  /** Override the frozen legacy allowlist (primarily for unit tests). */
  readonly allowlist?: BinaryEvidenceAllowlist;
  /** Explicit repo-relative file list to inspect instead of scanning git/disk (for unit tests). */
  readonly files?: readonly string[];
}

/** Frozen legacy allowlist captured on `main` for forward-only enforcement (#5306). */
export const LEGACY_BINARY_EVIDENCE_ALLOWLIST: BinaryEvidenceAllowlist = JSON.parse(
  readFileSync(join(import.meta.dirname, 'binary-evidence-allowlist.json'), 'utf8'),
) as BinaryEvidenceAllowlist;

function extOf(relPath: string): string {
  const slash = relPath.lastIndexOf('/');
  const dot = relPath.lastIndexOf('.');
  if (dot <= slash) return '';
  return relPath.slice(dot).toLowerCase();
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${bytes} B`;
}

/**
 * Returns true if the file is binary based on known binary extensions or a Git-style
 * NUL-byte check on the first 8 KiB.
 */
export function isBinaryFile(absPath: string, relPath = absPath): boolean {
  const ext = extOf(relPath.replace(/\\/g, '/'));
  if (KNOWN_BINARY_EXTENSIONS.has(ext)) return true;

  let fd: number;
  try {
    fd = openSync(absPath, 'r');
  } catch {
    return false;
  }
  try {
    const buf = Buffer.allocUnsafe(BINARY_SNIFF_BYTES);
    const bytesRead = readSync(fd, buf, 0, BINARY_SNIFF_BYTES, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0) return true;
    }
    return false;
  } finally {
    closeSync(fd);
  }
}

function walkRepoFiles(root: string, dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_WALK_DIRS.has(entry.name)) continue;
      walkRepoFiles(root, join(dir, entry.name), out);
    } else if (entry.isFile()) {
      const rel = relative(root, join(dir, entry.name)).split(sep).join('/');
      out.push(rel);
    }
  }
}

function listCandidateFiles(root: string): string[] {
  if (existsSync(join(root, '.git'))) {
    const res = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    if (res.status === 0 && typeof res.stdout === 'string') {
      const seen = new Set<string>();
      for (const raw of res.stdout.split('\0')) {
        if (!raw) continue;
        seen.add(raw.replace(/\\/g, '/'));
      }
      return [...seen].sort();
    }
  }
  const files: string[] = [];
  walkRepoFiles(root, root, files);
  files.sort();
  return files;
}

/**
 * Enforces the forward-only binary evidence guard (#5306):
 * - Rejects any new binary media file under `docs/**` outside the frozen legacy allowlist.
 * - Rejects any new binary file > 1 MiB outside `assets/**` outside the frozen legacy allowlist.
 * - Rejects size growth on frozen legacy allowlisted binaries.
 */
export function checkBinaryEvidence(root: string, options: BinaryEvidenceOptions = {}): string[] {
  const maxBinaryBytes = options.maxBinaryBytes ?? MAX_BINARY_BYTES;
  const allowlist = options.allowlist ?? LEGACY_BINARY_EVIDENCE_ALLOWLIST;
  const docsMediaAllowlist = new Set(allowlist.docsMedia);
  const largeBinariesAllowlist = allowlist.largeBinaries;
  const files = options.files
    ? [...new Set(options.files.map((f) => f.replace(/\\/g, '/')))].sort()
    : listCandidateFiles(root);

  const errors: string[] = [];

  for (const rel of files) {
    const abs = join(root, rel);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;

    const ext = extOf(rel);
    const inDocs = rel.startsWith('docs/');
    const inAssets = rel.startsWith('assets/');

    if (inDocs && DOCS_MEDIA_EXTENSIONS.has(ext)) {
      if (!docsMediaAllowlist.has(rel)) {
        errors.push(
          `binary-evidence: ${rel} (${formatBytes(st.size)}) is a new binary media file under docs/. Host screenshots/videos externally via \`${UPLOAD_HELPER} ${rel}\` and link them in your log or PR (see ${EVIDENCE_DOC}).`,
        );
        continue;
      }

      if (st.size > maxBinaryBytes) {
        const cap = Object.hasOwn(largeBinariesAllowlist, rel)
          ? largeBinariesAllowlist[rel]
          : undefined;
        if (cap === undefined) {
          errors.push(
            `binary-evidence: legacy docs media ${rel} grew past ${formatBytes(maxBinaryBytes)} (${formatBytes(st.size)}). Host updated evidence externally via \`${UPLOAD_HELPER}\` instead of replacing legacy files in git (see ${EVIDENCE_DOC}).`,
          );
        } else if (st.size > cap) {
          errors.push(
            `binary-evidence: legacy docs media ${rel} grew to ${formatBytes(st.size)} (frozen cap ${formatBytes(cap)}). Host updated evidence externally via \`${UPLOAD_HELPER}\` (see ${EVIDENCE_DOC}).`,
          );
        }
      }
      continue;
    }

    if (!inAssets && st.size > maxBinaryBytes && isBinaryFile(abs, rel)) {
      const cap = Object.hasOwn(largeBinariesAllowlist, rel)
        ? largeBinariesAllowlist[rel]
        : undefined;
      if (cap !== undefined) {
        if (st.size > cap) {
          errors.push(
            `binary-evidence: legacy allowlisted binary ${rel} grew to ${formatBytes(st.size)} (frozen cap ${formatBytes(cap)}). Keep runtime game assets (.glb, .ktx2) under assets/ and host evidence externally via \`${UPLOAD_HELPER}\` (see ${EVIDENCE_DOC}).`,
          );
        }
      } else {
        errors.push(
          `binary-evidence: ${rel} is a new binary file > ${formatBytes(maxBinaryBytes)} (${formatBytes(st.size)}) outside assets/. Legitimate runtime game assets (e.g. .glb, .ktx2) belong under assets/; host review screenshots/videos externally via \`${UPLOAD_HELPER} ${rel}\` (see ${EVIDENCE_DOC}).`,
        );
      }
    }
  }

  return errors;
}

// Production dist/ JS parse profiler & SHA-256 WASM bundler duplication scanner (#5376, #5636).
// Layer 8: Node built-ins only (zero `@arcward/*` workspace imports).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { REPO_ROOT } from '../discover.ts';
import { profileJsModuleLifecycle } from './lifecycle.ts';

export interface DistWasmDuplicationEntry {
  readonly sha256: string;
  readonly wasmPath: string | null;
  readonly occurrences: number;
  readonly base64Bytes: number;
  readonly wastedBase64Bytes: number;
  readonly chunks: readonly string[];
}

export interface DistBundleAuditReport {
  readonly available: boolean;
  readonly distDir: string;
  readonly totalJsChunks: number;
  readonly totalJsRawBytes: number;
  readonly totalJsGzipBytes: number;
  readonly jsDistParseMs: number;
  readonly totalEmbeddedWasmBlobs: number;
  readonly uniqueEmbeddedWasmHashes: number;
  readonly duplicatedExtraBlobs: number;
  readonly duplicatedWasmBase64Bytes: number;
  readonly wasmDistDuplicationFactor: number;
  readonly duplicates: readonly DistWasmDuplicationEntry[];
}

const EMBEDDED_WASM_B64_RE = /['"`](AGFzbQE[A-Za-z0-9+/=]{12,})['"`]/g;

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

type ReaddirWithTypes = (
  dir: string,
  options: { readonly withFileTypes: true },
) => readonly { readonly name: string; isDirectory(): boolean }[];

function isEnoent(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT';
}

function unavailableDistReport(distDir: string): DistBundleAuditReport {
  return {
    available: false,
    distDir,
    totalJsChunks: 0,
    totalJsRawBytes: 0,
    totalJsGzipBytes: 0,
    jsDistParseMs: 0,
    totalEmbeddedWasmBlobs: 0,
    uniqueEmbeddedWasmHashes: 0,
    duplicatedExtraBlobs: 0,
    duplicatedWasmBase64Bytes: 0,
    wasmDistDuplicationFactor: 0,
    duplicates: [],
  };
}

function collectJsFiles(dir: string, out: string[], readDir: ReaddirWithTypes): boolean {
  let entries: ReturnType<ReaddirWithTypes>;
  try {
    entries = readDir(dir, { withFileTypes: true });
  } catch (err) {
    // Vite rebuilds (`emptyOutDir: true`) can delete dist/assets or subdirs mid-walk (#5881).
    if (isEnoent(err)) return false;
    throw err;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out, readDir);
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(full);
  }
  return true;
}

/**
 * Scans built production chunks under `<distDir>/assets/*.js` for total JS raw/gzip wire size,
 * V8 JS parse latency, and SHA-256-deduplicated embedded WASM base64 duplication across worker builds.
 */
export function scanBuiltDistWasmDuplication(opts?: {
  readonly repoRoot?: string;
  readonly distDir?: string;
  readonly wasmPathBySha256?: ReadonlyMap<string, string>;
  readonly samples?: number;
  readonly fs?: {
    readonly readdirSync?: ReaddirWithTypes;
    readonly readFileSync?: (filePath: string) => Buffer;
  };
}): DistBundleAuditReport {
  const repoRoot = opts?.repoRoot ?? REPO_ROOT;
  const rawDist = opts?.distDir ? resolve(opts.distDir) : join(repoRoot, 'apps', 'web', 'dist');
  const distRel = toPosix(relative(repoRoot, rawDist));
  const displayDist = distRel && !distRel.startsWith('..') ? distRel : 'dist';
  const assetsDir = join(rawDist, 'assets');
  const readDir: ReaddirWithTypes =
    opts?.fs?.readdirSync ?? ((dir, options) => readdirSync(dir, options));
  const readFile = opts?.fs?.readFileSync ?? ((filePath: string) => readFileSync(filePath));

  const jsFiles: string[] = [];
  if (!collectJsFiles(assetsDir, jsFiles, readDir)) {
    return unavailableDistReport(displayDist);
  }
  jsFiles.sort();

  let totalJsChunks = 0;
  let totalJsRawBytes = 0;
  let totalJsGzipBytes = 0;
  let jsDistParseMs = 0;
  let totalEmbeddedWasmBlobs = 0;

  const byHash = new Map<
    string,
    { base64Bytes: number; occurrences: number; chunks: Set<string> }
  >();
  const samples = Math.max(1, opts?.samples ?? 1);

  for (const absJs of jsFiles) {
    const chunkRel = toPosix(relative(rawDist, absJs));
    let buf: Buffer;
    try {
      buf = readFile(absJs);
    } catch (err) {
      // Chunk hashes rotate or disappear if `@arcward/web#build` runs concurrently (#5881).
      if (isEnoent(err)) continue;
      throw err;
    }
    totalJsChunks++;
    const code = buf.toString('utf8');
    totalJsRawBytes += buf.byteLength;
    totalJsGzipBytes += gzipSync(buf, { level: 9 }).byteLength;

    const jsProf = profileJsModuleLifecycle({ code, filename: chunkRel, samples });
    jsDistParseMs += jsProf.jsParseMs;

    for (const m of code.matchAll(EMBEDDED_WASM_B64_RE)) {
      const b64 = m[1];
      if (!b64) continue;
      let decoded: Buffer;
      try {
        decoded = Buffer.from(b64, 'base64');
      } catch {
        continue;
      }
      if (
        decoded.byteLength < 8 ||
        decoded[0] !== 0x00 ||
        decoded[1] !== 0x61 ||
        decoded[2] !== 0x73 ||
        decoded[3] !== 0x6d
      ) {
        continue;
      }
      const sha256 = createHash('sha256').update(decoded).digest('hex');
      totalEmbeddedWasmBlobs++;
      let entry = byHash.get(sha256);
      if (!entry) {
        entry = { base64Bytes: b64.length, occurrences: 0, chunks: new Set() };
        byHash.set(sha256, entry);
      }
      entry.occurrences++;
      entry.chunks.add(chunkRel);
    }
  }

  if (jsFiles.length > 0 && totalJsChunks === 0) {
    return unavailableDistReport(displayDist);
  }

  const duplicates: DistWasmDuplicationEntry[] = [];
  let duplicatedExtraBlobs = 0;
  let duplicatedWasmBase64Bytes = 0;

  for (const [sha256, entry] of byHash) {
    const extra = Math.max(0, entry.occurrences - 1);
    const wastedBase64Bytes = extra * entry.base64Bytes;
    duplicatedExtraBlobs += extra;
    duplicatedWasmBase64Bytes += wastedBase64Bytes;
    duplicates.push({
      sha256,
      wasmPath: opts?.wasmPathBySha256?.get(sha256) ?? null,
      occurrences: entry.occurrences,
      base64Bytes: entry.base64Bytes,
      wastedBase64Bytes,
      chunks: [...entry.chunks].sort(),
    });
  }

  duplicates.sort(
    (a, b) => b.occurrences - a.occurrences || b.wastedBase64Bytes - a.wastedBase64Bytes,
  );
  const uniqueEmbeddedWasmHashes = byHash.size;
  const wasmDistDuplicationFactor =
    uniqueEmbeddedWasmHashes > 0 ? totalEmbeddedWasmBlobs / uniqueEmbeddedWasmHashes : 0;

  return {
    available: true,
    distDir: displayDist,
    totalJsChunks,
    totalJsRawBytes,
    totalJsGzipBytes,
    jsDistParseMs,
    totalEmbeddedWasmBlobs,
    uniqueEmbeddedWasmHashes,
    duplicatedExtraBlobs,
    duplicatedWasmBase64Bytes,
    wasmDistDuplicationFactor,
    duplicates,
  };
}

/** Formats a concise Markdown summary of built `dist/` JS parse & WASM bundler duplication. */
export function formatDistAuditMarkdown(report: DistBundleAuditReport): string {
  if (!report.available) {
    return `- **Production Bundle (\`${report.distDir}\`):** not built (run \`pnpm --filter @arcward/web build\` or pass \`--dist <dir>\`)`;
  }
  const lines = [
    `- **Production JS (\`${report.distDir}\`):** ${report.totalJsChunks} chunks, ${(report.totalJsRawBytes / 1024).toFixed(1)} KiB raw / ${(report.totalJsGzipBytes / 1024).toFixed(1)} KiB gz-9, cold V8 JS parse **${report.jsDistParseMs.toFixed(2)} ms**`,
    `- **Bundler WASM Duplication:** ${report.totalEmbeddedWasmBlobs} embedded blobs across ${report.uniqueEmbeddedWasmHashes} unique SHA-256 WASMs (**${report.wasmDistDuplicationFactor.toFixed(2)}x** factor, ${report.duplicatedExtraBlobs} extra copies = **${(report.duplicatedWasmBase64Bytes / 1024).toFixed(1)} KiB** wasted base64 JS)`,
  ];
  const repeated = report.duplicates.filter((d) => d.occurrences > 1).slice(0, 10);
  if (repeated.length > 0) {
    lines.push(
      '',
      '| Duplicated WASM | Copies | Base64 B | Wasted B | Sample Chunks |',
      '| --- | ---: | ---: | ---: | --- |',
    );
    for (const d of repeated) {
      const label = d.wasmPath ? `\`${d.wasmPath}\`` : `\`sha256:${d.sha256.slice(0, 12)}\``;
      const sample = d.chunks.slice(0, 2).join(', ') + (d.chunks.length > 2 ? ', …' : '');
      lines.push(
        `| ${label} | ${d.occurrences}x | ${d.base64Bytes} | ${d.wastedBase64Bytes} | \`${sample}\` |`,
      );
    }
  }
  return lines.join('\n');
}

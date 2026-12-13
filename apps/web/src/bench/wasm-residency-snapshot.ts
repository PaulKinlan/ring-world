// Pure-TS analyzer for built `apps/web/dist/` chunk graphs, static import closures,
// base64 WASM duplication, and cold V8 ESM parse timings (#5643, #5607).
// Uses zero DOM globals and optional `process.getBuiltinModule` so it runs cleanly in
// both browsers and Node without `@types/node`.
import { BUDGETS } from '@arcward/core';

export type WebBootGraphId = 'index' | 'worldgen' | 'sim' | 'render' | 'net' | 'audio';

export const WEB_BOOT_GRAPH_IDS: readonly WebBootGraphId[] = [
  'index',
  'worldgen',
  'sim',
  'render',
  'net',
  'audio',
] as const;

export interface WebBootChunkInfo {
  readonly path: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly staticImports: readonly string[];
  readonly dynamicImports: readonly string[];
  readonly wasmHashes: readonly string[];
}

export interface WebBootGraphSummary {
  readonly id: WebBootGraphId;
  readonly entryPath: string | null;
  readonly chunkCount: number;
  readonly chunkPaths: readonly string[];
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly uniqueWasmHashes: number;
  readonly totalWasmBlobs: number;
  readonly coldParseMs: number | null;
}

export interface WebBootWasmDuplicateEntry {
  readonly hash: string;
  readonly count: number;
  readonly base64Bytes: number;
  readonly rawBytes: number;
  readonly chunkPaths: readonly string[];
}

export interface WebBootWasmDuplicationSummary {
  readonly uniqueHashes: number;
  readonly totalBlobs: number;
  readonly duplicationFactor: number;
  readonly wastedBase64Bytes: number;
  readonly wastedRawBytes: number;
  readonly topDuplicates: readonly WebBootWasmDuplicateEntry[];
}

export interface WebBootLifecycleSnapshot {
  readonly builtDistPresent: boolean;
  readonly distDir: string | null;
  readonly totalChunks: number;
  readonly totalRawBytes: number;
  readonly totalGzipBytes: number;
  readonly totalColdParseMs: number | null;
  readonly workerColdParseMsSum: number | null;
  readonly graphs: Readonly<Record<WebBootGraphId, WebBootGraphSummary>>;
  readonly wasmDuplication: WebBootWasmDuplicationSummary;
  readonly budgets: {
    readonly firstViewMs: number;
    readonly mainThreadBlockMs: number;
  };
}

export interface ChunkGraphAnalyzeOptions {
  readonly indexHtml?: string;
  readonly chunks: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  readonly distDir?: string | null;
  readonly entryOverrides?: Partial<Record<WebBootGraphId, string | null>>;
  readonly measureParseMs?: (chunkPath: string, code: string) => number | null;
  readonly measureGzipBytes?: (code: string) => number;
  readonly hashBlob?: (b64: string) => string;
}

const STATIC_SIDE_EFFECT_IMPORT_RE = /(?:^|[;\n\r{}])\s*import\s*['"]([^'"]+)['"]/gm;
const STATIC_FROM_IMPORT_RE =
  /(?:^|[;\n\r{}])\s*(?:import|export)(?=[{\s*$A-Za-z_])[^;\n\r'"]*?\bfrom\s*['"]([^'"]+)['"]/gm;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const SCRIPT_SRC_RE = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
const MODULEPRELOAD_RE =
  /<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
const WASM_B64_RE = /AGFzbQE[A-Za-z0-9+/=]{8,}/g;

const textEncoder = new TextEncoder();

interface BuiltinFs {
  existsSync(path: string): boolean;
  readdirSync(
    path: string,
    opts: { withFileTypes: true },
  ): Array<{
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }>;
  readFileSync(path: string, encoding: 'utf8'): string;
}

interface BuiltinPath {
  join(...parts: string[]): string;
  dirname(p: string): string;
  resolve(...parts: string[]): string;
}

interface BuiltinUrl {
  fileURLToPath(u: string): string;
}

interface BuiltinZlib {
  gzipSync(buf: Uint8Array, opts?: { level?: number }): Uint8Array;
}

interface BuiltinCrypto {
  createHash(alg: 'sha256'): {
    update(data: string | Uint8Array): { digest(enc: 'hex'): string };
  };
}

interface BuiltinVm {
  SourceTextModule?: new (code: string, opts?: { identifier?: string }) => unknown;
  Script?: new (code: string, opts?: { filename?: string }) => unknown;
}

function getBuiltin<T>(id: string): T | undefined {
  const proc = (
    globalThis as unknown as {
      process?: { getBuiltinModule?: (name: string) => unknown };
    }
  ).process;
  return proc?.getBuiltinModule?.(id) as T | undefined;
}

/** Normalizes relative or root-anchored asset specifiers into `assets/...` keys. */
export function normalizeAssetSpecifier(fromPath: string, specifier: string): string | null {
  if (
    !specifier ||
    specifier.startsWith('data:') ||
    specifier.startsWith('http:') ||
    specifier.startsWith('https:')
  ) {
    return null;
  }
  let raw = specifier.split(/[?#]/, 1)[0] ?? '';
  if (!raw) return null;
  if (raw.startsWith('/')) {
    raw = raw.slice(1);
    return raw;
  }
  if (!raw.startsWith('./') && !raw.startsWith('../')) {
    return raw;
  }
  const baseParts = fromPath.split('/');
  baseParts.pop();
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      baseParts.pop();
    } else {
      baseParts.push(part);
    }
  }
  return baseParts.join('/');
}

/** Extracts normalized static `import`/`export ... from` and dynamic `import(...)` edges from ESM source. */
export function extractEsModuleImports(
  fromPath: string,
  source: string,
): { staticImports: string[]; dynamicImports: string[] } {
  const staticSet = new Set<string>();
  const dynamicSet = new Set<string>();

  STATIC_SIDE_EFFECT_IMPORT_RE.lastIndex = 0;
  for (
    let m = STATIC_SIDE_EFFECT_IMPORT_RE.exec(source);
    m !== null;
    m = STATIC_SIDE_EFFECT_IMPORT_RE.exec(source)
  ) {
    const spec = m[1];
    if (!spec) continue;
    const norm = normalizeAssetSpecifier(fromPath, spec);
    if (norm) staticSet.add(norm);
  }

  STATIC_FROM_IMPORT_RE.lastIndex = 0;
  for (
    let m = STATIC_FROM_IMPORT_RE.exec(source);
    m !== null;
    m = STATIC_FROM_IMPORT_RE.exec(source)
  ) {
    const spec = m[1];
    if (!spec) continue;
    const norm = normalizeAssetSpecifier(fromPath, spec);
    if (norm) staticSet.add(norm);
  }

  DYNAMIC_IMPORT_RE.lastIndex = 0;
  for (let m = DYNAMIC_IMPORT_RE.exec(source); m !== null; m = DYNAMIC_IMPORT_RE.exec(source)) {
    const spec = m[1];
    if (!spec) continue;
    const norm = normalizeAssetSpecifier(fromPath, spec);
    if (norm && !staticSet.has(norm)) dynamicSet.add(norm);
  }

  return {
    staticImports: [...staticSet].sort(),
    dynamicImports: [...dynamicSet].sort(),
  };
}

/** Extracts embedded base64 WASM binary payloads (`AGFzbQE...`) from a bundled JS module. */
export function extractEmbeddedWasmBase64Blobs(source: string): string[] {
  const blobs: string[] = [];
  WASM_B64_RE.lastIndex = 0;
  for (let m = WASM_B64_RE.exec(source); m !== null; m = WASM_B64_RE.exec(source)) {
    if (m[0]) blobs.push(m[0]);
  }
  return blobs;
}

/** Computes a deterministic decoded byte count from a base64 string without requiring Node `Buffer`. */
export function decodedBase64ByteLength(b64: string): number {
  const len = b64.length;
  if (len === 0) return 0;
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  return Math.max(0, Math.floor((len * 3) / 4) - pad);
}

function fnv1a64Hex(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** Computes the transitive sorted closure of static ESM imports starting from `entryPath`. */
export function computeStaticClosure(
  entryPath: string | null,
  chunks: ReadonlyMap<string, Pick<WebBootChunkInfo, 'staticImports'>>,
): string[] {
  if (!entryPath || !chunks.has(entryPath)) return [];
  const visited = new Set<string>();
  const queue: string[] = [entryPath];
  while (queue.length > 0) {
    const cur = queue.shift() as string;
    if (visited.has(cur)) continue;
    const node = chunks.get(cur);
    if (!node) continue;
    visited.add(cur);
    for (const dep of node.staticImports) {
      if (!visited.has(dep) && chunks.has(dep)) {
        queue.push(dep);
      }
    }
  }
  return [...visited].sort();
}

/** Detects eager entry and worker/worklet entry paths from `index.html` and built asset paths. */
export function detectEntryPaths(
  indexHtml: string,
  assetPaths: readonly string[],
  overrides?: Partial<Record<WebBootGraphId, string | null>>,
): Record<WebBootGraphId, string | null> {
  let indexEntry: string | null = null;
  SCRIPT_SRC_RE.lastIndex = 0;
  const scriptMatch = SCRIPT_SRC_RE.exec(indexHtml);
  if (scriptMatch?.[1]) {
    indexEntry = normalizeAssetSpecifier('index.html', scriptMatch[1]);
  }
  if (!indexEntry) {
    MODULEPRELOAD_RE.lastIndex = 0;
    const preloadMatch = MODULEPRELOAD_RE.exec(indexHtml);
    if (preloadMatch?.[1]) {
      indexEntry = normalizeAssetSpecifier('index.html', preloadMatch[1]);
    }
  }
  if (!indexEntry) {
    indexEntry =
      assetPaths.find((p) => /^assets\/index-[^/]+\.js$/.test(p)) ??
      assetPaths.find((p) => p.endsWith('index.js')) ??
      null;
  }

  const pickByPatterns = (patterns: readonly RegExp[]): string | null => {
    for (const re of patterns) {
      const hit = assetPaths.find((p) => re.test(p));
      if (hit) return hit;
    }
    return null;
  };

  return {
    index: overrides?.index !== undefined ? overrides.index : indexEntry,
    worldgen:
      overrides?.worldgen !== undefined
        ? overrides.worldgen
        : pickByPatterns([
            /^assets\/worldgen-boot-/i,
            /worldgen.*worker/i,
            /^assets\/worldgen-[^-]+\.js$/i,
            /worldgen/i,
          ]),
    sim:
      overrides?.sim !== undefined
        ? overrides.sim
        : pickByPatterns([
            /^assets\/sim-boot-/i,
            /sim.*worker/i,
            /^assets\/sim-[^-]+\.js$/i,
            /\/sim-/i,
          ]),
    render:
      overrides?.render !== undefined
        ? overrides.render
        : pickByPatterns([
            /^assets\/render-boot-/i,
            /render.*worker/i,
            /^assets\/render-[^-]+\.js$/i,
            /\/render-/i,
          ]),
    net:
      overrides?.net !== undefined
        ? overrides.net
        : pickByPatterns([
            /^assets\/net-[^-]+\.js$/i,
            /^assets\/net-boot-/i,
            /net.*worker/i,
            /\/net-/i,
          ]),
    audio:
      overrides?.audio !== undefined
        ? overrides.audio
        : pickByPatterns([/^assets\/audio-[^-]+\.js$/i, /worklet/i, /audio.*worker/i, /\/audio-/i]),
  };
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/** Analyzes an in-memory chunk map (`Record` or `Map`) and produces a structured lifecycle snapshot. */
export function analyzeChunkGraphMap(opts: ChunkGraphAnalyzeOptions): WebBootLifecycleSnapshot {
  const chunkEntries: Array<[string, string]> =
    opts.chunks instanceof Map ? [...opts.chunks.entries()] : Object.entries(opts.chunks);
  chunkEntries.sort((a, b) => a[0].localeCompare(b[0]));

  const hashFn = opts.hashBlob ?? fnv1a64Hex;
  const gzipFn = opts.measureGzipBytes ?? ((code: string) => textEncoder.encode(code).byteLength);

  const chunkMap = new Map<string, WebBootChunkInfo>();
  const parseMsMap = new Map<string, number>();
  let anyParseMeasured = false;
  let totalRawBytes = 0;
  let totalGzipBytes = 0;

  const blobAgg = new Map<
    string,
    { count: number; base64Bytes: number; rawBytes: number; chunks: Set<string> }
  >();

  for (const [rawPath, code] of chunkEntries) {
    const path = rawPath.startsWith('/') ? rawPath.slice(1) : rawPath;
    const rawBytes = textEncoder.encode(code).byteLength;
    const gzipBytes = gzipFn(code);
    const { staticImports, dynamicImports } = extractEsModuleImports(path, code);
    const blobs = extractEmbeddedWasmBase64Blobs(code);
    const wasmHashes: string[] = [];

    for (const b64 of blobs) {
      const hash = hashFn(b64);
      wasmHashes.push(hash);
      const existing = blobAgg.get(hash);
      if (existing) {
        existing.count += 1;
        existing.chunks.add(path);
      } else {
        blobAgg.set(hash, {
          count: 1,
          base64Bytes: b64.length,
          rawBytes: decodedBase64ByteLength(b64),
          chunks: new Set([path]),
        });
      }
    }

    if (opts.measureParseMs) {
      const ms = opts.measureParseMs(path, code);
      if (ms !== null && Number.isFinite(ms)) {
        anyParseMeasured = true;
        parseMsMap.set(path, ms);
      }
    }

    totalRawBytes += rawBytes;
    totalGzipBytes += gzipBytes;
    chunkMap.set(path, { path, rawBytes, gzipBytes, staticImports, dynamicImports, wasmHashes });
  }

  const assetPaths = [...chunkMap.keys()];
  const entries = detectEntryPaths(opts.indexHtml ?? '', assetPaths, opts.entryOverrides);
  const graphs = {} as Record<WebBootGraphId, WebBootGraphSummary>;

  for (const id of WEB_BOOT_GRAPH_IDS) {
    const entryPath = entries[id];
    const closure = computeStaticClosure(entryPath, chunkMap);
    let gRaw = 0;
    let gGzip = 0;
    let gBlobs = 0;
    const gWasmSet = new Set<string>();
    let gParse = 0;
    let gHasParse = false;

    for (const p of closure) {
      const info = chunkMap.get(p);
      if (!info) continue;
      gRaw += info.rawBytes;
      gGzip += info.gzipBytes;
      gBlobs += info.wasmHashes.length;
      for (const h of info.wasmHashes) gWasmSet.add(h);
      const pMs = parseMsMap.get(p);
      if (pMs !== undefined) {
        gHasParse = true;
        gParse += pMs;
      }
    }

    graphs[id] = {
      id,
      entryPath,
      chunkCount: closure.length,
      chunkPaths: closure,
      rawBytes: gRaw,
      gzipBytes: gGzip,
      uniqueWasmHashes: gWasmSet.size,
      totalWasmBlobs: gBlobs,
      coldParseMs: gHasParse ? round3(gParse) : null,
    };
  }

  let totalBlobs = 0;
  let wastedBase64Bytes = 0;
  let wastedRawBytes = 0;
  const duplicates: WebBootWasmDuplicateEntry[] = [];
  for (const [hash, agg] of blobAgg.entries()) {
    totalBlobs += agg.count;
    if (agg.count > 1) {
      wastedBase64Bytes += (agg.count - 1) * agg.base64Bytes;
      wastedRawBytes += (agg.count - 1) * agg.rawBytes;
      duplicates.push({
        hash,
        count: agg.count,
        base64Bytes: agg.base64Bytes,
        rawBytes: agg.rawBytes,
        chunkPaths: [...agg.chunks].sort(),
      });
    }
  }
  duplicates.sort((a, b) => b.count - a.count || b.rawBytes - a.rawBytes);

  const uniqueHashes = blobAgg.size;
  const duplicationFactor = uniqueHashes > 0 ? round3(totalBlobs / uniqueHashes) : 0;

  let totalColdParseMs: number | null = null;
  if (anyParseMeasured) {
    let sum = 0;
    for (const v of parseMsMap.values()) sum += v;
    totalColdParseMs = round3(sum);
  }

  let workerColdParseMsSum: number | null = null;
  let hasWorkerParse = false;
  let workerSum = 0;
  for (const id of ['worldgen', 'sim', 'render', 'net', 'audio'] as const) {
    const ms = graphs[id].coldParseMs;
    if (ms !== null) {
      hasWorkerParse = true;
      workerSum += ms;
    }
  }
  if (hasWorkerParse) workerColdParseMsSum = round3(workerSum);

  return {
    builtDistPresent: chunkMap.size > 0,
    distDir: opts.distDir ?? null,
    totalChunks: chunkMap.size,
    totalRawBytes,
    totalGzipBytes,
    totalColdParseMs,
    workerColdParseMsSum,
    graphs,
    wasmDuplication: {
      uniqueHashes,
      totalBlobs,
      duplicationFactor,
      wastedBase64Bytes,
      wastedRawBytes,
      topDuplicates: duplicates.slice(0, 8),
    },
    budgets: {
      firstViewMs: BUDGETS.firstViewMs,
      mainThreadBlockMs: BUDGETS.mainThreadBlockMs,
    },
  };
}

/** Reads built `apps/web/dist/index.html` and `assets/*.js` into memory in Node (`0` DOM globals). */
export function readBuiltDistChunks(distDirOverride?: string): {
  distDir: string | null;
  indexHtml: string;
  chunks: Map<string, string>;
} {
  const fs = getBuiltin<BuiltinFs>('node:fs');
  const path = getBuiltin<BuiltinPath>('node:path');
  const url = getBuiltin<BuiltinUrl>('node:url');
  const chunks = new Map<string, string>();
  if (!fs || !path) {
    return { distDir: distDirOverride ?? null, indexHtml: '', chunks };
  }
  const distDir =
    distDirOverride ??
    (url
      ? path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '../../dist')
      : path.resolve('dist'));
  const assetsDir = path.join(distDir, 'assets');
  if (!fs.existsSync(distDir) || !fs.existsSync(assetsDir)) {
    return { distDir, indexHtml: '', chunks };
  }
  const indexPath = path.join(distDir, 'index.html');
  const indexHtml = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : '';
  const walk = (dir: string, relPrefix: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = `${relPrefix}/${ent.name}`;
      if (ent.isDirectory()) {
        walk(full, rel);
      } else if (ent.isFile() && ent.name.endsWith('.js')) {
        chunks.set(rel, fs.readFileSync(full, 'utf8'));
      }
    }
  };
  walk(assetsDir, 'assets');
  return { distDir, indexHtml, chunks };
}

/** Parses one chunk via `vm.SourceTextModule` (when `--experimental-vm-modules` is active) or `vm.Script`. */
export function parseEsmModuleCold(chunkPath: string, code: string, runId: number): number | null {
  const vm = getBuiltin<BuiltinVm>('node:vm');
  const STM = vm?.SourceTextModule;
  const ScriptCtor = vm?.Script;
  const canTime = typeof performance !== 'undefined' && typeof performance.now === 'function';
  if (!canTime || (typeof STM !== 'function' && typeof ScriptCtor !== 'function')) {
    return null;
  }
  const id = `boot-lifecycle://${chunkPath}?run=${runId}`;
  const t0 = performance.now();
  if (typeof STM === 'function') {
    void new STM(code, { identifier: id });
  } else if (typeof ScriptCtor === 'function') {
    try {
      void new ScriptCtor(code, { filename: id });
    } catch {
      return null;
    }
  }
  return performance.now() - t0;
}

/**
 * Inspects a built `apps/web/dist` directory on Node (`node:fs`, `node:zlib`, `node:crypto`,
 * `node:vm`). Gracefully returns an empty `builtDistPresent: false` snapshot if `dist/` is absent.
 */
export function captureWebBootLifecycleSnapshot(
  distDirOverride?: string,
): WebBootLifecycleSnapshot {
  const zlib = getBuiltin<BuiltinZlib>('node:zlib');
  const crypto = getBuiltin<BuiltinCrypto>('node:crypto');
  const { distDir, indexHtml, chunks } = readBuiltDistChunks(distDirOverride);

  if (chunks.size === 0) {
    return analyzeChunkGraphMap({ indexHtml, chunks, distDir });
  }

  let seq = 0;

  return analyzeChunkGraphMap({
    indexHtml,
    chunks,
    distDir,
    hashBlob: crypto
      ? (b64: string) => crypto.createHash('sha256').update(b64).digest('hex').slice(0, 16)
      : undefined,
    measureGzipBytes: zlib
      ? (code: string) => zlib.gzipSync(textEncoder.encode(code), { level: 9 }).byteLength
      : undefined,
    measureParseMs: (chunkPath: string, code: string) => parseEsmModuleCold(chunkPath, code, ++seq),
  });
}

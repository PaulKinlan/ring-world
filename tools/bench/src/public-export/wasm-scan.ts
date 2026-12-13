// Deterministic static scanner across all repo `.wasm` + `.wat` modules for `/benchmarks`.
// Reuses `inspectWasmBinary` from `../auto-research/lifecycle.ts` (`Layer 8` compliant).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import {
  inspectWasmBinary,
  profileWasmColdCost,
  WASM_PAGE_BYTES,
} from '../auto-research/lifecycle.ts';
import { round3, type WasmFleetSummary } from './schema.ts';

const MAX_WASM_MODULE_BYTES_CAP = 4096;
const DETERMINISTIC_MS_PER_KIB_WASM = 0.018;
const DETERMINISTIC_BASE_COMPILE_MS = 0.025;

interface WatMemoryBounds {
  readonly declared: boolean;
  readonly imported: boolean;
  readonly initialPages: number;
  readonly maxPages: number | null;
  readonly unbounded: boolean;
}

interface WasmPackageRollup {
  readonly packageId: string;
  readonly moduleCount: number;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly initialPages: number;
  readonly unboundedMemoryCount: number;
  readonly simdModules: number;
  readonly zeroImportModules: number;
  readonly decodeCompileInitMs: number;
}

export interface WasmFleetScanResult {
  readonly summary: WasmFleetSummary;
  readonly byPackage: ReadonlyMap<string, WasmPackageRollup>;
}

interface MutablePackageRollup {
  moduleCount: number;
  rawBytes: number;
  gzipBytes: number;
  initialPages: number;
  unboundedMemoryCount: number;
  simdModules: number;
  zeroImportModules: number;
  decodeCompileInitMs: number;
}

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.turbo', 'fixtures']);

/**
 * Parses `.wat` `(memory ...)` declarations (including optional `(export "...")` and `(import ...)`).
 */
export function parseWatMemoryBounds(watSource: string): WatMemoryBounds {
  const stripped = watSource.replace(/;;[^\n]*/g, '').replace(/\(;[\s\S]*?;\)/g, '');
  const importMatch = stripped.match(
    /\(\s*import\s+"[^"]*"\s+"[^"]*"\s+\(\s*memory(?:\s+\$[^\s()]+)?\s+(\d+)(?:\s+(\d+))?\s*\)\s*\)/,
  );
  if (importMatch) {
    const initialPages = Number(importMatch[1] ?? 0);
    const maxPages = importMatch[2] !== undefined ? Number(importMatch[2]) : null;
    return {
      declared: true,
      imported: true,
      initialPages,
      maxPages,
      unbounded: false,
    };
  }
  const declMatch = stripped.match(
    /\(\s*memory(?:\s+\$[^\s()]+)?(?:\s+\(\s*export\s+"[^"]*"\s*\))?\s+(\d+)(?:\s+(\d+))?\s*\)/,
  );
  if (!declMatch) {
    return { declared: false, imported: false, initialPages: 0, maxPages: null, unbounded: false };
  }
  const initialPages = Number(declMatch[1] ?? 0);
  const maxPages = declMatch[2] !== undefined ? Number(declMatch[2]) : null;
  return {
    declared: true,
    imported: false,
    initialPages,
    maxPages,
    unbounded: maxPages === null,
  };
}

function walkWasmFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkWasmFiles(full, out);
    } else if (entry.name.endsWith('.wasm')) {
      out.push(full);
    }
  }
}

function resolvePackageId(repoRoot: string, filePath: string): string {
  const rel = relative(repoRoot, filePath).split(sep);
  if (rel.length >= 2 && (rel[0] === 'packages' || rel[0] === 'apps' || rel[0] === 'demos')) {
    return `${rel[0]}/${rel[1]}`;
  }
  return rel[0] ?? 'unknown';
}

function estimateDeterministicCompileMs(rawBytes: number): number {
  return DETERMINISTIC_BASE_COMPILE_MS + (rawBytes / 1024) * DETERMINISTIC_MS_PER_KIB_WASM;
}

/**
 * Deterministically inspects every `.wasm` binary (and sibling `.wat`) under `packages/`,
 * `apps/`, and `demos/`. Set `measureCompile` only for explicit live host timing runs.
 */
export function scanRepoWasmFleet(
  repoRoot: string,
  opts?: { readonly measureCompile?: boolean },
): WasmFleetScanResult {
  const files: string[] = [];
  for (const rootDir of ['packages', 'apps', 'demos']) {
    walkWasmFiles(join(repoRoot, rootDir), files);
  }
  files.sort();

  const map = new Map<string, MutablePackageRollup>();
  let totalModules = 0;
  let rawBytes = 0;
  let gzipSumBytes = 0;
  let totalInitialPages = 0;
  let unboundedMemoryModules = 0;
  let simdModules = 0;
  let zeroImportModules = 0;

  for (const filePath of files) {
    const bytes = new Uint8Array(readFileSync(filePath));
    const binary = inspectWasmBinary(bytes);
    if (!binary.valid) continue;

    const watPath = filePath.replace(/\.wasm$/, '.wat');
    const watBounds = existsSync(watPath)
      ? parseWatMemoryBounds(readFileSync(watPath, 'utf8'))
      : null;

    const initialPages = binary.memory.hasMemory
      ? binary.memory.initialPages
      : (watBounds?.initialPages ?? 0);
    const unbounded = binary.unboundedMemory || Boolean(watBounds?.declared && watBounds.unbounded);
    const isSimd = binary.simdTier === 'fixed-width-v128';
    const isZeroImport = binary.importsCount === 0;
    const coldMs = opts?.measureCompile
      ? profileWasmColdCost(bytes, { samples: 3 }).totalMs
      : estimateDeterministicCompileMs(binary.byteLength);

    totalModules += 1;
    rawBytes += binary.byteLength;
    gzipSumBytes += binary.gzipBytes;
    totalInitialPages += initialPages;
    if (unbounded) unboundedMemoryModules += 1;
    if (isSimd) simdModules += 1;
    if (isZeroImport) zeroImportModules += 1;

    const packageId = resolvePackageId(repoRoot, filePath);
    let bucket = map.get(packageId);
    if (!bucket) {
      bucket = {
        moduleCount: 0,
        rawBytes: 0,
        gzipBytes: 0,
        initialPages: 0,
        unboundedMemoryCount: 0,
        simdModules: 0,
        zeroImportModules: 0,
        decodeCompileInitMs: 0,
      };
      map.set(packageId, bucket);
    }
    bucket.moduleCount += 1;
    bucket.rawBytes += binary.byteLength;
    bucket.gzipBytes += binary.gzipBytes;
    bucket.initialPages += initialPages;
    if (unbounded) bucket.unboundedMemoryCount += 1;
    if (isSimd) bucket.simdModules += 1;
    if (isZeroImport) bucket.zeroImportModules += 1;
    bucket.decodeCompileInitMs += coldMs;
  }

  const byPackage = new Map<string, WasmPackageRollup>();
  for (const [packageId, bucket] of [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    byPackage.set(packageId, {
      packageId,
      moduleCount: bucket.moduleCount,
      rawBytes: bucket.rawBytes,
      gzipBytes: bucket.gzipBytes,
      initialPages: bucket.initialPages,
      unboundedMemoryCount: bucket.unboundedMemoryCount,
      simdModules: bucket.simdModules,
      zeroImportModules: bucket.zeroImportModules,
      decodeCompileInitMs: round3(bucket.decodeCompileInitMs),
    });
  }

  const singleInstanceLinearMiB = Number(
    ((totalInitialPages * WASM_PAGE_BYTES) / (1024 * 1024)).toFixed(2),
  );

  return {
    summary: {
      totalModules,
      maxModuleBytesCap: MAX_WASM_MODULE_BYTES_CAP,
      rawBytes,
      gzipSumBytes,
      totalInitialPages,
      singleInstanceLinearMiB,
      unboundedMemoryModules,
      simdModules,
      zeroImportModules,
    },
    byPackage,
  };
}

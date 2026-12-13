// Amortized WASM/JS cold-boot lifecycle profiler, binary section inspector, and
// break-even math (`docs/design/64-perf-dashboard-and-hill-climbing.md`, issue #5376).
// Layer 8: Node built-ins only (zero `@arcward/*` workspace imports).
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { type DistBundleAuditReport, formatDistAuditMarkdown } from './dist-scanner.ts';
import type { RepoWasmLifecycleReport } from './repo-wasm-scan.ts';
import { inspectWasmCodeCapabilities, type WasmSimdTier } from './wasm-simd.ts';

export {
  type RepoWasmLifecycleReport,
  type RuntimeThreadRealm,
  type ScannedWasmLifecycleEntry,
  scanRepoWasmLifecycle,
  type WasmResidencyClass,
  WORLDGEN_WORKER_POOL_SIZE,
} from './repo-wasm-scan.ts';
export type { DistBundleAuditReport, WasmSimdTier };

export const WASM_PAGE_BYTES = 65_536;

interface WasmMemoryInspection {
  readonly hasMemory: boolean;
  readonly imported: boolean;
  readonly initialPages: number;
  readonly maxPages: number | null;
  readonly initialBytes: number;
}

export interface WasmBinaryInspection {
  readonly valid: boolean;
  readonly byteLength: number;
  readonly gzipBytes: number;
  readonly sha256: string;
  readonly memory: WasmMemoryInspection;
  readonly unboundedMemory: boolean;
  readonly simdTier: WasmSimdTier;
  readonly relaxedSimdOpcodes: readonly number[];
  readonly hasMemoryGrow: boolean;
  readonly importsCount: number;
  readonly exportsCount: number;
  readonly functionCount: number;
  readonly dataSegmentCount: number;
  readonly dataSegmentBytes: number;
  readonly codeSectionBytes: number;
  readonly customSectionBytes: number;
}

export interface WasmColdCostProfile {
  readonly base64Bytes: number;
  readonly decodeMs: number;
  readonly compileMs: number;
  readonly instantiateMs: number | null;
  readonly totalMs: number;
}

export interface JsColdCostProfile {
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly jsParseMs: number;
  readonly compileOk: boolean;
}

interface WasmBreakEvenInput {
  readonly decodeMs: number;
  readonly compileMs: number;
  readonly instantiateMs: number;
  readonly jsColdOffsetMs?: number;
  readonly savedMsPerCall: number;
  readonly sessionCalls?: number;
  readonly threadFanOut?: number;
  readonly compiledPerWorker?: boolean;
}

interface WasmBreakEvenResult {
  readonly coldOverheadMs: number;
  readonly breakEvenCalls: number;
  readonly amortizedNetMs: number | null;
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return (sorted.length & 1) === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) * 0.5;
}

function readVarUint(bytes: Uint8Array, start: number, limit: number): [number, number] | null {
  let result = 0;
  let shift = 0;
  let pos = start;
  while (pos < limit && shift < 35) {
    const b = bytes[pos++] ?? 0;
    if (shift === 28 && (b & 0xf0) !== 0) return null;
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result >>> 0, pos];
    shift += 7;
  }
  return null;
}

function skipVarInt(bytes: Uint8Array, start: number, limit: number): number | null {
  let pos = start;
  for (let i = 0; i < 10 && pos < limit; i++) {
    const b = bytes[pos++] ?? 0;
    if ((b & 0x80) === 0) return pos;
  }
  return null;
}

function skipName(bytes: Uint8Array, start: number, limit: number): number | null {
  const len = readVarUint(bytes, start, limit);
  if (!len || len[1] + len[0] > limit) return null;
  return len[1] + len[0];
}

function readLimits(
  bytes: Uint8Array,
  start: number,
  limit: number,
): { initialPages: number; maxPages: number | null; next: number } | null {
  if (start >= limit) return null;
  const flags = bytes[start] ?? 0;
  const init = readVarUint(bytes, start + 1, limit);
  if (!init) return null;
  if ((flags & 0x01) === 0) return { initialPages: init[0], maxPages: null, next: init[1] };
  const max = readVarUint(bytes, init[1], limit);
  if (!max) return null;
  return { initialPages: init[0], maxPages: max[0], next: max[1] };
}

function skipInitExpr(bytes: Uint8Array, start: number, limit: number): number | null {
  let pos = start;
  while (pos < limit) {
    const op = bytes[pos++] ?? 0;
    if (op === 0x0b) return pos;
    if (op === 0x41 || op === 0x42 || op === 0xd0) {
      const next = skipVarInt(bytes, pos, limit);
      if (next === null) return null;
      pos = next;
    } else if (op === 0x43) {
      pos += 4;
    } else if (op === 0x44) {
      pos += 8;
    } else if (op === 0x23 || op === 0xd2) {
      const next = readVarUint(bytes, pos, limit);
      if (!next) return null;
      pos = next[1];
    } else if (op === 0xfd) {
      const sub = readVarUint(bytes, pos, limit);
      if (!sub) return null;
      pos = sub[0] === 0x0c ? sub[1] + 16 : sub[1];
    }
  }
  return null;
}

/**
 * Pure-TS WebAssembly v1 binary section inspector extracting raw/gzip-9 byte sizes,
 * memory initial/max `64 KiB` pages, imports/exports, functions, code bytes, and data segments.
 */
export function inspectWasmBinary(bytes: Uint8Array): WasmBinaryInspection {
  const byteLength = bytes.byteLength;
  const gzipBytes = gzipSync(bytes, { level: 9 }).byteLength;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const emptyMem: WasmMemoryInspection = {
    hasMemory: false,
    imported: false,
    initialPages: 0,
    maxPages: null,
    initialBytes: 0,
  };
  const invalid = (valid = false): WasmBinaryInspection => ({
    valid,
    byteLength,
    gzipBytes,
    sha256,
    memory: emptyMem,
    unboundedMemory: false,
    simdTier: 'none',
    relaxedSimdOpcodes: [],
    hasMemoryGrow: false,
    importsCount: 0,
    exportsCount: 0,
    functionCount: 0,
    dataSegmentCount: 0,
    dataSegmentBytes: 0,
    codeSectionBytes: 0,
    customSectionBytes: 0,
  });

  if (
    byteLength < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d ||
    bytes[4] !== 0x01 ||
    bytes[5] !== 0x00 ||
    bytes[6] !== 0x00 ||
    bytes[7] !== 0x00
  ) {
    return invalid(false);
  }

  let memory = emptyMem;
  let importsCount = 0;
  let exportsCount = 0;
  let functionCount = 0;
  let dataSegmentCount = 0;
  let dataSegmentBytes = 0;
  let codeSectionBytes = 0;
  let customSectionBytes = 0;
  let pos = 8;

  while (pos < byteLength) {
    const id = bytes[pos++] ?? 0;
    const sizeInfo = readVarUint(bytes, pos, byteLength);
    if (!sizeInfo || sizeInfo[1] + sizeInfo[0] > byteLength) return invalid(false);
    const start = sizeInfo[1];
    const end = start + sizeInfo[0];
    pos = end;

    if (id === 0) {
      customSectionBytes += sizeInfo[0];
    } else if (id === 2) {
      const count = readVarUint(bytes, start, end);
      if (!count) return invalid(false);
      importsCount = count[0];
      let p = count[1];
      for (let i = 0; i < count[0]; i++) {
        const modEnd = skipName(bytes, p, end);
        const fieldEnd = modEnd !== null ? skipName(bytes, modEnd, end) : null;
        if (fieldEnd === null || fieldEnd >= end) return invalid(false);
        const kind = bytes[fieldEnd] ?? 0;
        p = fieldEnd + 1;
        if (kind === 0x00) {
          const idx = readVarUint(bytes, p, end);
          if (!idx) return invalid(false);
          p = idx[1];
        } else if (kind === 0x01 || kind === 0x02) {
          const lim = readLimits(bytes, kind === 0x01 ? p + 1 : p, end);
          if (!lim) return invalid(false);
          if (kind === 0x02 && !memory.hasMemory) {
            memory = {
              hasMemory: true,
              imported: true,
              initialPages: lim.initialPages,
              maxPages: lim.maxPages,
              initialBytes: lim.initialPages * WASM_PAGE_BYTES,
            };
          }
          p = lim.next;
        } else if (kind === 0x03) {
          p += 2;
        } else if (kind === 0x04) {
          const tag = readVarUint(bytes, p + 1, end);
          if (!tag) return invalid(false);
          p = tag[1];
        } else {
          return invalid(false);
        }
      }
    } else if (id === 3) {
      const count = readVarUint(bytes, start, end);
      if (count) functionCount = count[0];
    } else if (id === 5) {
      const count = readVarUint(bytes, start, end);
      if (!count) return invalid(false);
      let p = count[1];
      for (let i = 0; i < count[0]; i++) {
        const lim = readLimits(bytes, p, end);
        if (!lim) return invalid(false);
        if (i === 0) {
          memory = {
            hasMemory: true,
            imported: false,
            initialPages: lim.initialPages,
            maxPages: lim.maxPages,
            initialBytes: lim.initialPages * WASM_PAGE_BYTES,
          };
        }
        p = lim.next;
      }
    } else if (id === 7) {
      const count = readVarUint(bytes, start, end);
      if (count) exportsCount = count[0];
    } else if (id === 10) {
      codeSectionBytes += sizeInfo[0];
    } else if (id === 11) {
      const count = readVarUint(bytes, start, end);
      if (!count) return invalid(false);
      dataSegmentCount = count[0];
      let p = count[1];
      for (let i = 0; i < count[0]; i++) {
        const mode = readVarUint(bytes, p, end);
        if (!mode) return invalid(false);
        p = mode[1];
        if (mode[0] === 2) {
          const memIdx = readVarUint(bytes, p, end);
          if (!memIdx) return invalid(false);
          p = memIdx[1];
        }
        if (mode[0] === 0 || mode[0] === 2) {
          const exprEnd = skipInitExpr(bytes, p, end);
          if (exprEnd === null) return invalid(false);
          p = exprEnd;
        }
        const segLen = readVarUint(bytes, p, end);
        if (!segLen || segLen[1] + segLen[0] > end) return invalid(false);
        dataSegmentBytes += segLen[0];
        p = segLen[1] + segLen[0];
      }
    }
  }

  const valid = WebAssembly.validate(new Uint8Array(bytes));
  const caps = valid
    ? inspectWasmCodeCapabilities(bytes)
    : { simdTier: 'none' as const, relaxedSimdOpcodes: [], hasMemoryGrow: false };
  return {
    valid,
    byteLength,
    gzipBytes,
    sha256,
    memory,
    unboundedMemory: memory.hasMemory && memory.maxPages === null,
    simdTier: caps.simdTier,
    relaxedSimdOpcodes: caps.relaxedSimdOpcodes,
    hasMemoryGrow: caps.hasMemoryGrow,
    importsCount,
    exportsCount,
    functionCount,
    dataSegmentCount,
    dataSegmentBytes,
    codeSectionBytes,
    customSectionBytes,
  };
}

function decodeBase64Sync(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const buf = Buffer.from(b64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.length));
  out.set(buf);
  return out;
}

function buildStubImports(mod: WebAssembly.Module): WebAssembly.Imports {
  const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {};
  for (const desc of WebAssembly.Module.imports(mod)) {
    let ns = imports[desc.module];
    if (!ns) {
      ns = {};
      imports[desc.module] = ns;
    }
    if (desc.kind === 'function') ns[desc.name] = () => 0;
    else if (desc.kind === 'global') ns[desc.name] = new WebAssembly.Global({ value: 'f64' }, 0);
    else if (desc.kind === 'memory') ns[desc.name] = new WebAssembly.Memory({ initial: 1 });
    else if (desc.kind === 'table') {
      ns[desc.name] = new WebAssembly.Table({ initial: 0, element: 'anyfunc' });
    }
  }
  return imports;
}

/**
 * Measures real V8 base64 decode, `new WebAssembly.Module`, and `new WebAssembly.Instance`
 * cold startup latency in milliseconds (`hrtime.bigint` median over `samples`).
 */
export function profileWasmColdCost(
  bytes: Uint8Array,
  opts?: { readonly samples?: number },
): WasmColdCostProfile {
  const samples = Math.max(1, opts?.samples ?? 3);
  const b64 = Buffer.from(bytes).toString('base64');
  const decodeSamples: number[] = [];
  const compileSamples: number[] = [];
  const instSamples: number[] = [];

  for (let i = 0; i < samples; i++) {
    const t0 = process.hrtime.bigint();
    const decoded = decodeBase64Sync(b64);
    const t1 = process.hrtime.bigint();
    decodeSamples.push(Number(t1 - t0) / 1_000_000);

    try {
      const c0 = process.hrtime.bigint();
      const mod = new WebAssembly.Module(decoded);
      const c1 = process.hrtime.bigint();
      compileSamples.push(Number(c1 - c0) / 1_000_000);

      try {
        const stub = WebAssembly.Module.imports(mod).length === 0 ? {} : buildStubImports(mod);
        const i0 = process.hrtime.bigint();
        new WebAssembly.Instance(mod, stub);
        const i1 = process.hrtime.bigint();
        instSamples.push(Number(i1 - i0) / 1_000_000);
      } catch {
        // Skip generic instantiation timing if import bounds fail.
      }
    } catch {
      // Skip invalid module compile timing.
    }
  }

  const decodeMs = medianOf(decodeSamples);
  const compileMs = medianOf(compileSamples);
  const instantiateMs = instSamples.length > 0 ? medianOf(instSamples) : null;
  return {
    base64Bytes: b64.length,
    decodeMs,
    compileMs,
    instantiateMs,
    totalMs: decodeMs + compileMs + (instantiateMs ?? 0),
  };
}

function prepareSourceForVmScript(source: string): string {
  return source
    .replace(/\bimport\.meta\b/g, '({url:""})')
    .replace(/(^|[;\n])[ \t]*import\s+type\b[^;]*;/gm, '$1;')
    .replace(
      /(^|[;\n])[ \t]*import\s*(?:\{[^}]*\}|\*\s+as\s+\w+|[^;]*?from)\s*['"][^'"]+['"]\s*;?/gm,
      '$1;',
    )
    .replace(/(^|[;\n])[ \t]*import\s*['"][^'"]+['"]\s*;?/gm, '$1;')
    .replace(/(^|[;\n])[ \t]*export\s+type\s+[^;]*;/gm, '$1;')
    .replace(/^\s*export\s+(?:declare\s+)?(?:interface|type)\s+[A-Za-z0-9_$]+[\s\S]*?\n\}/gm, '')
    .replace(/(^|[;\n])[ \t]*export\s+\*[\s\S]*?from\s+['"][^'"]+['"]\s*;?/gm, '$1;')
    .replace(/(^|[;\n])[ \t]*export\s+\{[^}]*\}\s*(?:from\s+['"][^'"]+['"])?\s*;?/gm, '$1;')
    .replace(/(^|[;\n])[ \t]*export\s+default\s+/gm, '$1const __default = ')
    .replace(/(^|[;\n])[ \t]*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '$1')
    .replace(/\(([^()]*)\)\s*:\s*[A-Za-z0-9_$<>[\]|&\s.,]+(?=\s*\{)/g, (_, params: string) => {
      const clean = params.replace(/([A-Za-z0-9_$]+)\s*\??\s*:\s*[^,)]+/g, '$1');
      return `(${clean})`;
    });
}

/**
 * Measures raw UTF-8 bytes, gzip-9 bytes, and V8 `vm.Script` parse+compile cost (`jsParseMs`)
 * for a JS or `bytes*.ts` module source string without experimental Node warnings.
 */
export function profileJsModuleLifecycle(opts: {
  readonly code: string;
  readonly filename?: string;
  readonly samples?: number;
}): JsColdCostProfile {
  const rawBuf = Buffer.from(opts.code, 'utf8');
  const rawBytes = rawBuf.byteLength;
  const gzipBytes = gzipSync(rawBuf, { level: 9 }).byteLength;
  const samples = Math.max(1, opts.samples ?? 3);
  const filename = opts.filename ?? 'module.js';
  const body = prepareSourceForVmScript(opts.code);

  const parseSamples: number[] = [];
  let compileOk = true;
  for (let i = 0; i < samples; i++) {
    try {
      const t0 = process.hrtime.bigint();
      new Script(`(function(){${body}\n})`, { filename: `${filename}#${i}` });
      const t1 = process.hrtime.bigint();
      parseSamples.push(Number(t1 - t0) / 1_000_000);
    } catch {
      compileOk = false;
      break;
    }
  }

  return {
    rawBytes,
    gzipBytes,
    jsParseMs: compileOk ? medianOf(parseSamples) : 0,
    compileOk,
  };
}

/**
 * Computes amortized WASM startup break-even calls and session net milliseconds saved
 * after accounting for per-worker decode, compile, and instantiation costs.
 */
export function computeWasmBreakEven(input: WasmBreakEvenInput): WasmBreakEvenResult {
  const fanOut = Math.max(1, input.threadFanOut ?? 1);
  const workerScale = input.compiledPerWorker === false ? 1 : fanOut;
  const coldSingle = Math.max(
    0,
    input.decodeMs + input.compileMs + input.instantiateMs - (input.jsColdOffsetMs ?? 0),
  );
  const coldOverheadMs = coldSingle * workerScale;
  const breakEvenCalls =
    input.savedMsPerCall > 0
      ? Math.ceil(coldOverheadMs / input.savedMsPerCall)
      : Number.POSITIVE_INFINITY;
  const amortizedNetMs =
    typeof input.sessionCalls === 'number' && Number.isFinite(input.sessionCalls)
      ? input.sessionCalls * input.savedMsPerCall - coldOverheadMs
      : null;
  return { coldOverheadMs, breakEvenCalls, amortizedNetMs };
}

/** Formats a concise Markdown summary of repository WASM cold-cost, SIMD safety, and thread residency. */
export function formatRepoWasmLifecycleMarkdown(report: RepoWasmLifecycleReport): string {
  const desktopMiB = (report.totalEstimatedResidentRamBytes / (1024 * 1024)).toFixed(2);
  const mobileMiB = (report.totalEstimatedMobileResidentRamBytes / (1024 * 1024)).toFixed(2);
  const rawKiB = (report.totalRawWasmBytes / 1024).toFixed(1);
  const gzKiB = (report.totalGzipWasmBytes / 1024).toFixed(1);
  const lines: string[] = [
    `# WASM/JS Lifecycle & Thread Residency Audit (${report.totalWasmModules} binaries)`,
    '',
    `- **Total raw / gzip-9 WASM:** ${rawKiB} KiB / ${gzKiB} KiB`,
    `- **Estimated Resident WASM Linear Memory:** ${desktopMiB} MiB desktop (4x worldgen) / ${mobileMiB} MiB mobile (1x worldgen)`,
    `- **Memory Bounds & SIMD Guard:** unbounded=${report.unboundedMemoryCount}, fixed-width-v128=${report.fixedWidthSimdCount}, relaxed-simd-violations=${report.relaxedSimdViolationCount}`,
    `- **Residency:** eager=${report.byResidency['eager-boot-resident']}, lazy=${report.byResidency['lazy-resident']}, ephemeral=${report.byResidency.ephemeral}, demo-only=${report.byResidency['demo-only']}`,
    `- **Realms:** main=${report.byRealm.main}, worldgen=${report.byRealm.worldgen}, sim=${report.byRealm.sim}, render=${report.byRealm.render}, audio-worklet=${report.byRealm['audio-worklet']}, collector=${report.byRealm.collector}`,
    formatDistAuditMarkdown(report.distAudit),
    '',
    '| Module | Raw / Gz B | Pages (Max) | SIMD | Cold | Fan-out | Desktop RAM | Residency |',
    '| --- | ---: | ---: | --- | ---: | ---: | ---: | --- |',
  ];
  const top = [...report.modules].sort(
    (a, b) =>
      b.estimatedResidentRamBytes - a.estimatedResidentRamBytes ||
      b.coldCost.totalMs - a.coldCost.totalMs,
  );
  for (const m of top.slice(0, 25)) {
    const ramKb = (m.estimatedResidentRamBytes / 1024).toFixed(0);
    const maxStr = m.binary.memory.maxPages !== null ? String(m.binary.memory.maxPages) : '∞';
    lines.push(
      `| \`${m.wasmPath}\` | ${m.binary.byteLength} / ${m.binary.gzipBytes} | ${m.binary.memory.initialPages} (${maxStr}) | \`${m.binary.simdTier}\` | ${m.coldCost.totalMs.toFixed(3)} ms | ${m.threadFanOut}x | ${ramKb} KiB | \`${m.residencyClass}\` |`,
    );
  }
  return lines.join('\n');
}

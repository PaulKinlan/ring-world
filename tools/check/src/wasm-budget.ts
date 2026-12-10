// Enforces the synchronous <= 4,096 B budget, zero-import policy, and sibling .wat
// source rule for every checked-in WebAssembly binary under packages/ (Refs #2059).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const MAX_SYNC_WASM_BYTES = 4096;

/**
 * Legacy WASM modules that link against sibling detmath/noise WASM exports rather than
 * host JS APIs. Frozen: new kernels (and all audio/render/sim/light modules) must declare
 * zero WASM imports so `new WebAssembly.Instance(mod, {})` stays self-contained.
 */
export const LEGACY_ALLOWED_WASM_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  'packages/detmath/wasm/detmath-trig.wasm': ['rem.mem', 'rem.rempio2'],
  'packages/noise/wasm/noise-tile.wasm': [
    'base.mem',
    'base.hash_lane',
    'base.to_i32_slow',
    'base.wrap',
    'base.setup_octaves',
  ],
  'packages/worldgen/src/climate/wasm/climate-kernel.wasm': ['env.dexp'],
  'packages/worldgen/src/fauna/wasm/fauna-place-kernel.wasm': ['env.dsin'],
  'packages/worldgen/src/features/wasm/features-grid-kernel.wasm': ['env.dsin'],
  'packages/worldgen/src/features/wasm/features-probe-kernel.wasm': ['env.dsin', 'env.dcos'],
  'packages/worldgen/src/terrain/wasm/scalar-kernel.wasm': ['env.dsin', 'env.dcos'],
  'packages/worldgen/src/terrain/wasm/terrain-kernel.wasm': ['env.dsin'],
  'packages/worldgen/src/volume/wasm/base-kernel.wasm': ['env.dsin', 'env.dcos'],
  'packages/worldgen/src/water/wasm/water-ground-kernel.wasm': ['env.dsin'],
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export interface ParsedWasmSummary {
  readonly byteLength: number;
  readonly imports: readonly string[];
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function listWasmFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'fixtures') {
      continue;
    }
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listWasmFiles(p));
    else if (entry.name.endsWith('.wasm')) out.push(p);
  }
  return out.sort();
}

function readVarUint(
  bytes: Uint8Array,
  start: number,
  limit = bytes.length,
): { readonly value: number; readonly next: number } | null {
  let result = 0;
  let shift = 0;
  let pos = start;
  while (pos < limit && shift < 35) {
    const byte = bytes[pos] ?? 0;
    pos++;
    if (shift === 28 && (byte & 0xf0) !== 0) {
      return null;
    }
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, next: pos };
    }
    shift += 7;
  }
  return null;
}

function readName(
  bytes: Uint8Array,
  start: number,
  limit: number,
): { readonly text: string; readonly next: number } | null {
  const lenInfo = readVarUint(bytes, start, limit);
  if (!lenInfo) return null;
  const end = lenInfo.next + lenInfo.value;
  if (end > limit) return null;
  return {
    text: utf8Decoder.decode(bytes.subarray(lenInfo.next, end)),
    next: end,
  };
}

function skipLimits(bytes: Uint8Array, start: number, limit: number): number | null {
  if (start >= limit) return null;
  const flags = bytes[start] ?? 0;
  const initial = readVarUint(bytes, start + 1, limit);
  if (!initial) return null;
  if ((flags & 0x01) === 0) return initial.next;
  const max = readVarUint(bytes, initial.next, limit);
  return max ? max.next : null;
}

function parseImportSection(bytes: Uint8Array, start: number, end: number): string[] | null {
  const countInfo = readVarUint(bytes, start, end);
  if (!countInfo) return null;
  let pos = countInfo.next;
  const imports: string[] = [];
  for (let i = 0; i < countInfo.value; i++) {
    const mod = readName(bytes, pos, end);
    if (!mod) return null;
    const field = readName(bytes, mod.next, end);
    if (!field) return null;
    pos = field.next;
    if (pos >= end) return null;
    const kind = bytes[pos] ?? 0;
    pos++;
    if (kind === 0x00) {
      const typeIdx = readVarUint(bytes, pos, end);
      if (!typeIdx) return null;
      pos = typeIdx.next;
    } else if (kind === 0x01) {
      if (pos >= end) return null;
      const nextPos = skipLimits(bytes, pos + 1, end);
      if (nextPos === null) return null;
      pos = nextPos;
    } else if (kind === 0x02) {
      const nextPos = skipLimits(bytes, pos, end);
      if (nextPos === null) return null;
      pos = nextPos;
    } else if (kind === 0x03) {
      if (pos + 2 > end) return null;
      pos += 2;
    } else if (kind === 0x04) {
      if (pos >= end) return null;
      const typeIdx = readVarUint(bytes, pos + 1, end);
      if (!typeIdx) return null;
      pos = typeIdx.next;
    } else {
      return null;
    }
    imports.push(`${mod.text}.${field.text}`);
  }
  return pos === end ? imports : null;
}

/**
 * Parses a WASM binary's header and section table via pure-TS LEB128 scanning (no WebAssembly
 * runtime calls required), returning byte length and declared imports (`module.field`).
 */
export function parseWasmHeaderAndImports(bytes: Uint8Array): ParsedWasmSummary | string {
  if (bytes.byteLength < 8) {
    return `invalid WASM binary: expected >= 8-byte header, got ${bytes.byteLength}`;
  }
  if (bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    return 'invalid WASM binary: missing \\0asm magic header';
  }
  if (bytes[4] !== 0x01 || bytes[5] !== 0x00 || bytes[6] !== 0x00 || bytes[7] !== 0x00) {
    return 'invalid WASM binary: unsupported version (expected 1)';
  }

  let pos = 8;
  const imports: string[] = [];
  while (pos < bytes.byteLength) {
    const sectionId = bytes[pos] ?? 0;
    pos++;
    const sizeInfo = readVarUint(bytes, pos, bytes.byteLength);
    if (!sizeInfo) {
      return `invalid WASM section ${sectionId}: truncated size`;
    }
    const sectionStart = sizeInfo.next;
    const sectionEnd = sectionStart + sizeInfo.value;
    if (sectionEnd < sectionStart || sectionEnd > bytes.byteLength) {
      return `invalid WASM section ${sectionId}: extends past EOF (${sectionEnd} > ${bytes.byteLength})`;
    }
    if (sectionId === 2) {
      const parsed = parseImportSection(bytes, sectionStart, sectionEnd);
      if (!parsed) {
        return 'invalid WASM import section (id 2)';
      }
      imports.push(...parsed);
    }
    pos = sectionEnd;
  }

  return { byteLength: bytes.byteLength, imports };
}

/**
 * Checks every `.wasm` binary under `packages/` against:
 * 1) synchronous `<= 4,096 B` size cap;
 * 2) sibling `.wat` source file presence;
 * 3) zero WASM imports (except frozen documented detmath/noise sibling links).
 */
export function checkWasmBudget(
  root: string,
  scanDirs: readonly string[] = ['packages'],
): string[] {
  const errors: string[] = [];
  for (const dir of scanDirs) {
    for (const file of listWasmFiles(join(root, dir))) {
      const rel = toPosix(relative(root, file));
      const watFile = `${file.slice(0, -5)}.wat`;
      if (!existsSync(watFile)) {
        errors.push(
          `${rel}: missing sibling .wat source file (${toPosix(relative(root, watFile))})`,
        );
      }

      const bytes = readFileSync(file);
      const parsed = parseWasmHeaderAndImports(bytes);
      if (typeof parsed === 'string') {
        errors.push(`${rel}: ${parsed}`);
        continue;
      }

      if (parsed.byteLength > MAX_SYNC_WASM_BYTES) {
        errors.push(
          `${rel}: WASM binary is ${parsed.byteLength} bytes (> ${MAX_SYNC_WASM_BYTES} B synchronous AudioWorklet/main-thread limit)`,
        );
      }

      const allowed = new Set(
        Object.hasOwn(LEGACY_ALLOWED_WASM_IMPORTS, rel)
          ? (LEGACY_ALLOWED_WASM_IMPORTS[rel] ?? [])
          : [],
      );
      const unexpected = parsed.imports.filter((imp) => !allowed.has(imp));
      if (unexpected.length > 0) {
        errors.push(
          `${rel}: unexpected WASM import(s) [${unexpected.join(', ')}] (new/non-legacy kernels must declare 0 imports)`,
        );
      }
    }
  }
  return errors;
}

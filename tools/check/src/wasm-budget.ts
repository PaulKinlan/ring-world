// Enforces the synchronous <= 4,096 B budget, zero-import policy, sibling .wat source rule,
// bounded linear memory (max pages), Fixed-Width 128-bit `v128` SIMD across runtime/tooling
// modules, and deterministic Relaxed-SIMD ban (`0xfd 0x100..0x114`) across packages/ & tools/.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const MAX_SYNC_WASM_BYTES = 4096;
export const MAX_WASM_MEMORY_PAGES = 4096;

/** Frozen allowlist of deterministic scalar reference libm modules (all runtime/tooling kernels must use Fixed-Width v128 SIMD). */
export const SCALAR_ONLY_WASM_ALLOWLIST: readonly string[] = Object.freeze([
  'packages/detmath/wasm/detmath-elem.wasm',
  'packages/detmath/wasm/detmath-pow.wasm',
  'packages/detmath/wasm/detmath-rempio2.wasm',
  'packages/detmath/wasm/detmath-trig.wasm',
]);
const SCALAR_ONLY_WASM_SET = new Set(SCALAR_ONLY_WASM_ALLOWLIST);

/**
 * Packages whose WebAssembly kernels must remain bit-exact deterministic across ARM64 NEON
 * and x86_64 SSE/AVX. Fixed-Width `v128` SIMD (`0xfd 0x00..0xff`) is explicitly allowed;
 * Relaxed SIMD (`0xfd 0x100..0x114`) is strictly banned.
 */
export const DETERMINISTIC_WASM_PACKAGES: readonly string[] = [
  'packages/core',
  'packages/detmath',
  'packages/noise',
  'packages/worldgen',
  'packages/sim',
  'packages/light',
  'packages/ringspec',
  'packages/rng',
];

export const RELAXED_SIMD_MIN_OPCODE = 0x100;
export const RELAXED_SIMD_MAX_OPCODE = 0x114;

/** W3C WebAssembly Relaxed SIMD (`0xfd` prefix + LEB128 `0x100..0x114`) opcode names. */
export const RELAXED_SIMD_OPCODE_NAMES: Readonly<Record<number, string>> = Object.fromEntries(
  (
    'i8x16.relaxed_swizzle i32x4.relaxed_trunc_f32x4_s i32x4.relaxed_trunc_f32x4_u ' +
    'i32x4.relaxed_trunc_f64x2_s_zero i32x4.relaxed_trunc_f64x2_u_zero f32x4.relaxed_madd ' +
    'f32x4.relaxed_nmadd f64x2.relaxed_madd f64x2.relaxed_nmadd i8x16.relaxed_laneselect ' +
    'i16x8.relaxed_laneselect i32x4.relaxed_laneselect i64x2.relaxed_laneselect ' +
    'f32x4.relaxed_min f32x4.relaxed_max f64x2.relaxed_min f64x2.relaxed_max ' +
    'i16x8.relaxed_q15mulr_s i16x8.relaxed_dot_i8x16_i7x16_s ' +
    'i32x4.relaxed_dot_i8x16_i7x16_add_s relaxed_simd_0x114'
  )
    .split(' ')
    .map((name, idx) => [RELAXED_SIMD_MIN_OPCODE + idx, name]),
);

/**
 * Legacy WASM modules that link against sibling detmath/noise WASM exports rather than
 * host JS APIs. Frozen: new kernels (and all audio/render/sim/light modules) must declare
 * zero WASM imports so `new WebAssembly.Instance(mod, {})` stays self-contained.
 */
export const LEGACY_ALLOWED_WASM_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  'packages/detmath/wasm/detmath-trig.wasm': ['rem.mem', 'rem.rempio2'],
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

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function listWasmFiles(dir: string, ext = '.wasm'): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'fixtures') {
      continue;
    }
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listWasmFiles(p, ext));
    else if (entry.name.endsWith(ext)) out.push(p);
  }
  return out.sort();
}

export function readVarUint(
  bytes: Uint8Array,
  start: number,
  limit = bytes.length,
): { readonly value: number; readonly next: number } | null {
  let result = 0;
  let shift = 0;
  let pos = start;
  while (pos < limit && shift < 35) {
    const byte = bytes[pos++] ?? 0;
    if (shift === 28 && (byte & 0xf0) !== 0) return null;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result >>> 0, next: pos };
    shift += 7;
  }
  return null;
}

export function readName(bytes: Uint8Array, start: number, limit: number) {
  const lenInfo = readVarUint(bytes, start, limit);
  if (!lenInfo) return null;
  const end = lenInfo.next + lenInfo.value;
  return end > limit
    ? null
    : { text: utf8Decoder.decode(bytes.subarray(lenInfo.next, end)), next: end };
}

function readLimits(bytes: Uint8Array, start: number, limit: number) {
  if (start >= limit) return null;
  const flags = bytes[start] ?? 0;
  const initial = readVarUint(bytes, start + 1, limit);
  if (!initial) return null;
  if ((flags & 0x01) === 0)
    return { initial: initial.value, max: null as number | null, next: initial.next };
  const max = readVarUint(bytes, initial.next, limit);
  return max ? { initial: initial.value, max: max.value, next: max.next } : null;
}

function parseImportSection(bytes: Uint8Array, start: number, end: number): string[] | null {
  const countInfo = readVarUint(bytes, start, end);
  if (!countInfo) return null;
  let pos = countInfo.next;
  const imports: string[] = [];
  for (let i = 0; i < countInfo.value; i++) {
    const mod = readName(bytes, pos, end);
    const field = mod ? readName(bytes, mod.next, end) : null;
    if (!mod || !field || field.next >= end) return null;
    pos = field.next;
    const kind = bytes[pos++] ?? 0;
    if (kind === 0x00) pos = readVarUint(bytes, pos, end)?.next ?? -1;
    else if (kind === 0x01) pos = pos < end ? (readLimits(bytes, pos + 1, end)?.next ?? -1) : -1;
    else if (kind === 0x02) pos = readLimits(bytes, pos, end)?.next ?? -1;
    else if (kind === 0x03) pos = pos + 2 <= end ? pos + 2 : -1;
    else if (kind === 0x04) pos = pos < end ? (readVarUint(bytes, pos + 1, end)?.next ?? -1) : -1;
    else return null;
    if (pos < 0) return null;
    imports.push(`${mod.text}.${field.text}`);
  }
  return pos === end ? imports : null;
}

export function walkWasmSections(
  bytes: Uint8Array,
  onSection: (sectionId: number, start: number, end: number) => string | null,
): string | null {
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
  while (pos < bytes.byteLength) {
    const sectionId = bytes[pos++] ?? 0;
    const sizeInfo = readVarUint(bytes, pos, bytes.byteLength);
    if (!sizeInfo) return `invalid WASM section ${sectionId}: truncated size`;
    const sectionEnd = sizeInfo.next + sizeInfo.value;
    if (sectionEnd < sizeInfo.next || sectionEnd > bytes.byteLength) {
      return `invalid WASM section ${sectionId}: extends past EOF (${sectionEnd} > ${bytes.byteLength})`;
    }
    const err = onSection(sectionId, sizeInfo.next, sectionEnd);
    if (err) return err;
    pos = sectionEnd;
  }
  return null;
}

/**
 * Parses a WASM binary's header and section table via pure-TS LEB128 scanning (no WebAssembly
 * runtime calls required), returning byte length and declared imports (`module.field`).
 */
export function parseWasmHeaderAndImports(bytes: Uint8Array): ParsedWasmSummary | string {
  const imports: string[] = [];
  const err = walkWasmSections(bytes, (sectionId, start, end) => {
    if (sectionId !== 2) return null;
    const parsed = parseImportSection(bytes, start, end);
    if (!parsed) return 'invalid WASM import section (id 2)';
    imports.push(...parsed);
    return null;
  });
  return err ?? { byteLength: bytes.byteLength, imports };
}

export interface WasmSimdScanResult {
  readonly hasFixedWidthSimd: boolean;
  readonly relaxedSimdOpcodes: readonly number[];
  readonly relaxedSimdMnemonics: readonly string[];
}

export function isDeterministicWasmPath(relPosixPath: string): boolean {
  const norm = toPosix(relPosixPath);
  return DETERMINISTIC_WASM_PACKAGES.some((pkg) => norm === pkg || norm.startsWith(`${pkg}/`));
}

const NO_IMM_OPS = new Set([0x00, 0x01, 0x05, 0x0b, 0x0f, 0x1a, 0x1b, 0xd1]);
const ONE_U32_OPS = new Set([0x0c, 0x0d, 0x10, 0x12, 0x3f, 0x40, 0xd2]);
const SINGLE_BYTE_BLOCKTYPES = new Set([0x40, 0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f]);
const FC_TWO_U32_OPS = new Set([8, 10, 12, 14]);
const FC_ONE_U32_OPS = new Set([9, 11, 13, 15, 16, 17]);

function skipLeb(bytes: Uint8Array, start: number, limit: number, maxBytes: number): number | null {
  let pos = start;
  for (let i = 0; i < maxBytes && pos < limit; i++) {
    if (((bytes[pos++] ?? 0) & 0x80) === 0) return pos;
  }
  return null;
}

function skipValType(bytes: Uint8Array, start: number, limit: number): number | null {
  if (start >= limit) return null;
  const b = bytes[start] ?? 0;
  return b === 0x63 || b === 0x64 ? skipLeb(bytes, start + 1, limit, 5) : start + 1;
}

function skipBlockType(bytes: Uint8Array, start: number, limit: number): number | null {
  if (start >= limit) return null;
  const b = bytes[start] ?? 0;
  if (SINGLE_BYTE_BLOCKTYPES.has(b)) return start + 1;
  return b === 0x63 || b === 0x64
    ? skipLeb(bytes, start + 1, limit, 5)
    : skipLeb(bytes, start, limit, 5);
}

function skipMemArg(bytes: Uint8Array, start: number, limit: number): number | null {
  const align = readVarUint(bytes, start, limit);
  if (!align) return null;
  let pos = align.next;
  if ((align.value & 0x40) !== 0) {
    pos = readVarUint(bytes, pos, limit)?.next ?? -1;
    if (pos < 0) return null;
  }
  return skipLeb(bytes, pos, limit, 10);
}

function skipTwoU32(bytes: Uint8Array, start: number, limit: number): number | null {
  const first = readVarUint(bytes, start, limit);
  return first ? (readVarUint(bytes, first.next, limit)?.next ?? null) : null;
}

function scanSimdOp(
  bytes: Uint8Array,
  start: number,
  limit: number,
  relaxedOpcodes: Set<number>,
): { readonly next: number; readonly fixedWidth: boolean } | string {
  const sub = readVarUint(bytes, start, limit);
  if (!sub) return 'invalid WASM 0xfd SIMD prefix: truncated sub-opcode';
  let pos = sub.next;
  const code = sub.value;
  if (code >= RELAXED_SIMD_MIN_OPCODE && code <= RELAXED_SIMD_MAX_OPCODE) {
    relaxedOpcodes.add(code);
    return { next: pos, fixedWidth: false };
  }
  if (code > 0xff) return `unsupported WASM 0xfd SIMD sub-opcode 0x${code.toString(16)}`;
  if ((code >= 0x00 && code <= 0x0b) || code === 0x5c || code === 0x5d) {
    const next = skipMemArg(bytes, pos, limit);
    if (next === null) return `invalid WASM SIMD 0x${code.toString(16)}: truncated memarg`;
    pos = next;
  } else if (code >= 0x54 && code <= 0x5b) {
    const next = skipMemArg(bytes, pos, limit);
    if (next === null || next + 1 > limit)
      return `invalid WASM SIMD lane mem op 0x${code.toString(16)}: truncated immediate`;
    pos = next + 1;
  } else if (code === 0x0c || code === 0x0d) {
    if (pos + 16 > limit) return `invalid WASM SIMD 0x${code.toString(16)}: truncated 16B imm`;
    pos += 16;
  } else if (code >= 0x15 && code <= 0x22) {
    if (pos + 1 > limit) return `invalid WASM SIMD lane op 0x${code.toString(16)}: truncated lane`;
    pos += 1;
  }
  return { next: pos, fixedWidth: true };
}

function skipPrefixedOp(
  op: number,
  bytes: Uint8Array,
  start: number,
  limit: number,
): number | string {
  const sub = readVarUint(bytes, start, limit);
  if (!sub) return `invalid WASM 0x${op.toString(16)} prefix: truncated sub-opcode`;
  const pos = sub.next;
  if (op === 0xfc) {
    if (sub.value <= 7) return pos;
    if (FC_TWO_U32_OPS.has(sub.value))
      return (
        skipTwoU32(bytes, pos, limit) ?? `invalid WASM 0xfc ${sub.value}: truncated immediates`
      );
    if (FC_ONE_U32_OPS.has(sub.value))
      return readVarUint(bytes, pos, limit)?.next ?? `invalid WASM 0xfc ${sub.value}: truncated`;
    return `unsupported WASM 0xfc sub-opcode 0x${sub.value.toString(16)}`;
  }
  if (sub.value === 0x03)
    return pos + 1 <= limit ? pos + 1 : 'invalid WASM atomic.fence: truncated immediate';
  if (sub.value <= 0x02 || (sub.value >= 0x10 && sub.value <= 0x4e)) {
    return skipMemArg(bytes, pos, limit) ?? `invalid WASM atomic 0x${sub.value.toString(16)}`;
  }
  return `unsupported WASM 0xfe atomic sub-opcode 0x${sub.value.toString(16)}`;
}

function scanCodeBody(
  bytes: Uint8Array,
  bodyStart: number,
  bodyEnd: number,
  relaxedOpcodes: Set<number>,
): { readonly hasFixedWidthSimd: boolean } | string {
  const localDeclCount = readVarUint(bytes, bodyStart, bodyEnd);
  if (!localDeclCount) return 'invalid WASM code body: truncated local count';
  let pos = localDeclCount.next;
  for (let i = 0; i < localDeclCount.value; i++) {
    const count = readVarUint(bytes, pos, bodyEnd);
    const nextPos = count ? skipValType(bytes, count.next, bodyEnd) : null;
    if (nextPos === null) return 'invalid WASM code body: truncated local declaration';
    pos = nextPos;
  }

  let hasFixedWidthSimd = false;
  while (pos < bodyEnd) {
    const op = bytes[pos++] ?? 0;
    if (NO_IMM_OPS.has(op) || (op >= 0x45 && op <= 0xc4)) continue;
    if (op === 0xfd) {
      const simd = scanSimdOp(bytes, pos, bodyEnd, relaxedOpcodes);
      if (typeof simd === 'string') return simd;
      if (simd.fixedWidth) hasFixedWidthSimd = true;
      pos = simd.next;
      continue;
    }
    if (op === 0xfc || op === 0xfe) {
      const next = skipPrefixedOp(op, bytes, pos, bodyEnd);
      if (typeof next === 'string') return next;
      pos = next;
      continue;
    }
    let next: number | null = null;
    if (op === 0x02 || op === 0x03 || op === 0x04) next = skipBlockType(bytes, pos, bodyEnd);
    else if (ONE_U32_OPS.has(op) || (op >= 0x20 && op <= 0x26)) {
      next = readVarUint(bytes, pos, bodyEnd)?.next ?? null;
    } else if (op === 0x11 || op === 0x13) next = skipTwoU32(bytes, pos, bodyEnd);
    else if (op >= 0x28 && op <= 0x3e) next = skipMemArg(bytes, pos, bodyEnd);
    else if (op === 0x41 || op === 0xd0) next = skipLeb(bytes, pos, bodyEnd, 5);
    else if (op === 0x42) next = skipLeb(bytes, pos, bodyEnd, 10);
    else if (op === 0x43 || op === 0x44) {
      const w = op === 0x43 ? 4 : 8;
      next = pos + w <= bodyEnd ? pos + w : null;
    } else if (op === 0x0e || op === 0x1c) {
      const count = readVarUint(bytes, pos, bodyEnd);
      if (count) {
        let cur: number | null = count.next;
        const n = op === 0x0e ? count.value + 1 : count.value;
        for (let i = 0; i < n && cur !== null; i++) {
          cur =
            op === 0x0e
              ? (readVarUint(bytes, cur, bodyEnd)?.next ?? null)
              : skipValType(bytes, cur, bodyEnd);
        }
        next = cur;
      }
    } else {
      return `unsupported WASM opcode 0x${op.toString(16)} in code section`;
    }
    if (next === null) return `invalid WASM opcode 0x${op.toString(16)}: truncated immediate`;
    pos = next;
  }
  return { hasFixedWidthSimd };
}

/**
 * Decodes every function body in a WASM binary's Code section (id 10), distinguishing
 * deterministic Fixed-Width 128-bit SIMD (`0xfd 0x00..0xff`) from non-deterministic
 * Relaxed SIMD (`0xfd 0x100..0x114`) without false positives on numeric immediates.
 */
export function scanWasmSimdOpcodes(bytes: Uint8Array): WasmSimdScanResult | string {
  let hasFixedWidthSimd = false;
  const relaxedSet = new Set<number>();

  const err = walkWasmSections(bytes, (sectionId, start, end) => {
    if (sectionId !== 10) return null;
    const funcCount = readVarUint(bytes, start, end);
    if (!funcCount) return 'invalid WASM code section (id 10): truncated function count';
    let fPos = funcCount.next;
    for (let i = 0; i < funcCount.value; i++) {
      const bodySize = readVarUint(bytes, fPos, end);
      if (!bodySize) return `invalid WASM code body #${i}: truncated size`;
      const bodyEnd = bodySize.next + bodySize.value;
      if (bodyEnd < bodySize.next || bodyEnd > end) {
        return `invalid WASM code body #${i}: extends past code section`;
      }
      const bodyRes = scanCodeBody(bytes, bodySize.next, bodyEnd, relaxedSet);
      if (typeof bodyRes === 'string') return `function #${i}: ${bodyRes}`;
      if (bodyRes.hasFixedWidthSimd) hasFixedWidthSimd = true;
      fPos = bodyEnd;
    }
    return fPos === end ? null : 'invalid WASM code section (id 10): trailing bytes';
  });
  if (err) return err;

  const relaxedSimdOpcodes = [...relaxedSet].sort((a, b) => a - b);
  const relaxedSimdMnemonics = relaxedSimdOpcodes.map(
    (code) => RELAXED_SIMD_OPCODE_NAMES[code] ?? `relaxed_simd_0x${code.toString(16)}`,
  );
  return { hasFixedWidthSimd, relaxedSimdOpcodes, relaxedSimdMnemonics };
}

export function stripWatCommentsAndStrings(src: string): string {
  const out: string[] = [];
  let i = 0;
  let depth = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (depth > 0) {
      if (ch === '(' && next === ';') {
        depth++;
        i += 2;
      } else if (ch === ';' && next === ')') {
        depth--;
        i += 2;
      } else i++;
      out.push(' ');
    } else if (ch === ';' && next === ';') {
      const nl = src.indexOf('\n', i + 2);
      i = nl === -1 ? src.length : nl;
      out.push(' ');
    } else if (ch === '(' && next === ';') {
      depth = 1;
      i += 2;
      out.push(' ');
    } else if (ch === '"') {
      i++;
      while (i < src.length) {
        if (src[i] === '\\' && i + 1 < src.length) i += 2;
        else if (src[i++] === '"') break;
      }
      out.push(' ');
    } else {
      out.push(ch ?? '');
      i++;
    }
  }
  return out.join('');
}

const WAT_RELAXED_SIMD_RE =
  /(?<=^|[\s()])(?:(?:i8x16|i16x8|i32x4|i64x2|f32x4|f64x2)\.relaxed_[a-z0-9_]+|relaxed_[a-z0-9_]+)(?=$|[\s()])/g;

export function scanWatRelaxedSimd(watSource: string): readonly string[] {
  const found = new Set<string>();
  for (const m of stripWatCommentsAndStrings(watSource).matchAll(WAT_RELAXED_SIMD_RE)) {
    found.add(m[0]);
  }
  return [...found].sort();
}

export interface WasmMemoryBounds {
  readonly initial: number;
  readonly max: number | null;
}

/** Parses defined linear memories (section id 5) and their `(flags, initial, max?)` limits. */
export function scanWasmDefinedMemories(bytes: Uint8Array): readonly WasmMemoryBounds[] | string {
  const limits: WasmMemoryBounds[] = [];
  const err = walkWasmSections(bytes, (sectionId, start, end) => {
    if (sectionId !== 5) return null;
    const count = readVarUint(bytes, start, end);
    if (!count) return 'invalid WASM memory section (id 5): truncated count';
    let pos = count.next;
    for (let i = 0; i < count.value; i++) {
      const lim = readLimits(bytes, pos, end);
      if (!lim) return 'invalid WASM memory section (id 5): invalid limits';
      limits.push({ initial: lim.initial, max: lim.max });
      pos = lim.next;
    }
    return pos === end ? null : 'invalid WASM memory section (id 5): trailing bytes';
  });
  return err ?? limits;
}

function checkDefinedMemoryBounds(rel: string, bytes: Uint8Array, errors: string[]): void {
  const memories = scanWasmDefinedMemories(bytes);
  if (typeof memories === 'string') {
    errors.push(`${rel}: ${memories}`);
    return;
  }
  for (let i = 0; i < memories.length; i++) {
    const mem = memories[i];
    if (!mem) continue;
    if (mem.max === null) {
      errors.push(
        `${rel}: WASM memory[${i}] (initial=${mem.initial}) has no maximum page bound (expected (memory ${mem.initial} <max>))`,
      );
    } else if (mem.max < mem.initial) {
      errors.push(
        `${rel}: WASM memory[${i}] maximum (${mem.max}) is less than initial (${mem.initial})`,
      );
    } else if (mem.max > MAX_WASM_MEMORY_PAGES) {
      errors.push(
        `${rel}: WASM memory[${i}] maximum (${mem.max} pages) exceeds ${MAX_WASM_MEMORY_PAGES}-page limit`,
      );
    }
  }
}

/**
 * Checks every `.wasm` binary under `packages/` and `tools/` against synchronous size cap,
 * sibling `.wat`, zero imports, bounded linear memory, and Fixed-Width `v128` SIMD.
 */
export function checkWasmBudget(
  root: string,
  scanDirs: readonly string[] = ['packages', 'tools'],
): string[] {
  const errors: string[] = [];
  for (const dir of scanDirs) {
    for (const file of listWasmFiles(join(root, dir))) {
      const rel = toPosix(relative(root, file));
      const watFile = `${file.slice(0, -5)}.wat`;
      const watRel = toPosix(relative(root, watFile));
      const hasWat = existsSync(watFile);
      if (!hasWat) errors.push(`${rel}: missing sibling .wat source file (${watRel})`);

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

      checkDefinedMemoryBounds(rel, bytes, errors);

      const simdScan = scanWasmSimdOpcodes(bytes);
      if (typeof simdScan === 'string') {
        errors.push(`${rel}: ${simdScan}`);
      } else {
        if (!SCALAR_ONLY_WASM_SET.has(rel) && !simdScan.hasFixedWidthSimd) {
          errors.push(
            `${rel}: missing Fixed-Width v128 SIMD opcodes (0xfd 0x00..0xff); scalar-only WASM kernels are forbidden outside SCALAR_ONLY_WASM_ALLOWLIST`,
          );
        }
        if (isDeterministicWasmPath(rel)) {
          if (simdScan.relaxedSimdOpcodes.length > 0) {
            const detail = simdScan.relaxedSimdOpcodes
              .map(
                (code, idx) =>
                  `${simdScan.relaxedSimdMnemonics[idx]} (0xfd 0x${code.toString(16)})`,
              )
              .join(', ');
            errors.push(
              `${rel}: uses banned Relaxed SIMD opcode(s) [${detail}] in deterministic package (non-deterministic across ARM64/x86_64; use Fixed-Width v128 SIMD 0xfd 0x00..0xff instead)`,
            );
          }
          if (hasWat) {
            const watRelaxed = scanWatRelaxedSimd(readFileSync(watFile, 'utf8'));
            if (watRelaxed.length > 0) {
              errors.push(
                `${watRel}: uses banned Relaxed SIMD mnemonic(s) [${watRelaxed.join(', ')}] in deterministic package (use Fixed-Width v128 SIMD instead)`,
              );
            }
          }
        }
      }
    }
  }
  return errors;
}

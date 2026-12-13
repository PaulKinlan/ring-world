// Pure-TS WebAssembly Code-section (id 10) capability scanner (#5376, #5636).
// Distinguishes deterministic Fixed-Width v128 SIMD (`0xfd 0x00..0xff`) from non-deterministic
// Relaxed SIMD (`0xfd 0x100..0x114`) and detects `memory.grow` (`0x40`).
// Layer 8: Node built-ins only (zero `@arcward/*` workspace imports).

export type WasmSimdTier = 'none' | 'scalar' | 'fixed-width-v128';

export interface WasmCodeCapabilities {
  readonly simdTier: WasmSimdTier;
  readonly relaxedSimdOpcodes: readonly number[];
  readonly hasMemoryGrow: boolean;
}

const RELAXED_SIMD_MIN_OPCODE = 0x100;
const RELAXED_SIMD_MAX_OPCODE = 0x114;
const NO_IMM_OPS = new Set([0x00, 0x01, 0x05, 0x0b, 0x0f, 0x1a, 0x1b, 0xd1]);
const ONE_U32_OPS = new Set([0x0c, 0x0d, 0x10, 0x12, 0x3f, 0x40, 0xd2]);
const SINGLE_BYTE_BLOCKTYPES = new Set([0x40, 0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f]);
const FC_TWO_U32_OPS = new Set([8, 10, 12, 14]);
const FC_ONE_U32_OPS = new Set([9, 11, 13, 15, 16, 17]);

function readU32(bytes: Uint8Array, start: number, limit: number): [number, number] | null {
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
  const align = readU32(bytes, start, limit);
  if (!align) return null;
  let pos = align[1];
  if ((align[0] & 0x40) !== 0) {
    const memIdx = readU32(bytes, pos, limit);
    if (!memIdx) return null;
    pos = memIdx[1];
  }
  return skipLeb(bytes, pos, limit, 10);
}

function skipTwoU32(bytes: Uint8Array, start: number, limit: number): number | null {
  const first = readU32(bytes, start, limit);
  if (!first) return null;
  const second = readU32(bytes, first[1], limit);
  return second ? second[1] : null;
}

function scanSimdOp(
  bytes: Uint8Array,
  start: number,
  limit: number,
  relaxedOpcodes: Set<number>,
): { readonly next: number; readonly fixedWidth: boolean } | null {
  const sub = readU32(bytes, start, limit);
  if (!sub) return null;
  let pos = sub[1];
  const code = sub[0];
  if (code >= RELAXED_SIMD_MIN_OPCODE && code <= RELAXED_SIMD_MAX_OPCODE) {
    relaxedOpcodes.add(code);
    return { next: pos, fixedWidth: false };
  }
  if (code > 0xff) return null;
  if ((code >= 0x00 && code <= 0x0b) || code === 0x5c || code === 0x5d) {
    const next = skipMemArg(bytes, pos, limit);
    if (next === null) return null;
    pos = next;
  } else if (code >= 0x54 && code <= 0x5b) {
    const next = skipMemArg(bytes, pos, limit);
    if (next === null || next + 1 > limit) return null;
    pos = next + 1;
  } else if (code === 0x0c || code === 0x0d) {
    if (pos + 16 > limit) return null;
    pos += 16;
  } else if (code >= 0x15 && code <= 0x22) {
    if (pos + 1 > limit) return null;
    pos += 1;
  }
  return { next: pos, fixedWidth: true };
}

function skipPrefixedOp(
  op: number,
  bytes: Uint8Array,
  start: number,
  limit: number,
): number | null {
  const sub = readU32(bytes, start, limit);
  if (!sub) return null;
  const pos = sub[1];
  if (op === 0xfc) {
    if (sub[0] <= 7) return pos;
    if (FC_TWO_U32_OPS.has(sub[0])) return skipTwoU32(bytes, pos, limit);
    if (FC_ONE_U32_OPS.has(sub[0])) return readU32(bytes, pos, limit)?.[1] ?? null;
    return null;
  }
  if (sub[0] === 0x03) return pos + 1 <= limit ? pos + 1 : null;
  if (sub[0] <= 0x02 || (sub[0] >= 0x10 && sub[0] <= 0x4e)) return skipMemArg(bytes, pos, limit);
  return null;
}

function scanCodeBody(
  bytes: Uint8Array,
  bodyStart: number,
  bodyEnd: number,
  relaxedOpcodes: Set<number>,
): { readonly hasFixedWidthSimd: boolean; readonly hasMemoryGrow: boolean } | null {
  const localDeclCount = readU32(bytes, bodyStart, bodyEnd);
  if (!localDeclCount) return null;
  let pos = localDeclCount[1];
  for (let i = 0; i < localDeclCount[0]; i++) {
    const count = readU32(bytes, pos, bodyEnd);
    const nextPos = count ? skipValType(bytes, count[1], bodyEnd) : null;
    if (nextPos === null) return null;
    pos = nextPos;
  }

  let hasFixedWidthSimd = false;
  let hasMemoryGrow = false;
  while (pos < bodyEnd) {
    const op = bytes[pos++] ?? 0;
    if (op === 0x40) hasMemoryGrow = true;
    if (NO_IMM_OPS.has(op) || (op >= 0x45 && op <= 0xc4)) continue;
    if (op === 0xfd) {
      const simd = scanSimdOp(bytes, pos, bodyEnd, relaxedOpcodes);
      if (!simd) return null;
      if (simd.fixedWidth) hasFixedWidthSimd = true;
      pos = simd.next;
      continue;
    }
    if (op === 0xfc || op === 0xfe) {
      const next = skipPrefixedOp(op, bytes, pos, bodyEnd);
      if (next === null) return null;
      pos = next;
      continue;
    }
    let next: number | null = null;
    if (op === 0x02 || op === 0x03 || op === 0x04) next = skipBlockType(bytes, pos, bodyEnd);
    else if (ONE_U32_OPS.has(op) || (op >= 0x20 && op <= 0x26))
      next = readU32(bytes, pos, bodyEnd)?.[1] ?? null;
    else if (op === 0x11 || op === 0x13) next = skipTwoU32(bytes, pos, bodyEnd);
    else if (op >= 0x28 && op <= 0x3e) next = skipMemArg(bytes, pos, bodyEnd);
    else if (op === 0x41 || op === 0xd0) next = skipLeb(bytes, pos, bodyEnd, 5);
    else if (op === 0x42) next = skipLeb(bytes, pos, bodyEnd, 10);
    else if (op === 0x43 || op === 0x44)
      next = pos + (op === 0x43 ? 4 : 8) <= bodyEnd ? pos + (op === 0x43 ? 4 : 8) : null;
    else if (op === 0x0e || op === 0x1c) {
      const count = readU32(bytes, pos, bodyEnd);
      if (count) {
        let cur: number | null = count[1];
        const n = op === 0x0e ? count[0] + 1 : count[0];
        for (let i = 0; i < n && cur !== null; i++) {
          cur =
            op === 0x0e
              ? (readU32(bytes, cur, bodyEnd)?.[1] ?? null)
              : skipValType(bytes, cur, bodyEnd);
        }
        next = cur;
      }
    } else return null;
    if (next === null) return null;
    pos = next;
  }
  return { hasFixedWidthSimd, hasMemoryGrow };
}

/**
 * Inspects a WebAssembly binary's Code section (id 10) for Fixed-Width `v128` SIMD,
 * Relaxed SIMD (`0xfd 0x100..0x114`), and `memory.grow` (`0x40`) instructions.
 */
export function inspectWasmCodeCapabilities(bytes: Uint8Array): WasmCodeCapabilities {
  const empty: WasmCodeCapabilities = {
    simdTier: 'none',
    relaxedSimdOpcodes: [],
    hasMemoryGrow: false,
  };
  if (
    bytes.byteLength < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    return empty;
  }
  let pos = 8;
  let hasFixedWidthSimd = false;
  let hasMemoryGrow = false;
  const relaxed = new Set<number>();
  while (pos < bytes.byteLength) {
    const id = bytes[pos++] ?? 0;
    const sizeInfo = readU32(bytes, pos, bytes.byteLength);
    if (!sizeInfo || sizeInfo[1] + sizeInfo[0] > bytes.byteLength) return empty;
    const start = sizeInfo[1];
    const end = start + sizeInfo[0];
    pos = end;
    if (id !== 10) continue;
    const count = readU32(bytes, start, end);
    if (!count) return empty;
    let p = count[1];
    for (let i = 0; i < count[0]; i++) {
      const bodyLen = readU32(bytes, p, end);
      if (!bodyLen || bodyLen[1] + bodyLen[0] > end) return empty;
      const body = scanCodeBody(bytes, bodyLen[1], bodyLen[1] + bodyLen[0], relaxed);
      if (!body) return empty;
      if (body.hasFixedWidthSimd) hasFixedWidthSimd = true;
      if (body.hasMemoryGrow) hasMemoryGrow = true;
      p = bodyLen[1] + bodyLen[0];
    }
  }
  return {
    simdTier: hasFixedWidthSimd ? 'fixed-width-v128' : 'scalar',
    relaxedSimdOpcodes: [...relaxed].sort((a, b) => a - b),
    hasMemoryGrow,
  };
}

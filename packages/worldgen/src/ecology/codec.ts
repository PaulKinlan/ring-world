// Deterministic little-endian binary persistence codec for `EcologyGrid` (task worldgen-ecology-grid).
// Validates magic, version, grid dimensions, species count, and 32-bit `ringKey` checksum
// before mutating `target` on decode.
import type { EcologyGrid } from './grid.ts';

/** 4-byte ASCII magic `'ECOL'` (little-endian uint32). */
export const ECOLOGY_CODEC_MAGIC = 0x4c4f4345;
export const ECOLOGY_CODEC_VERSION = 1;

const HEADER_BYTES = 28;

/** FNV-1a 32-bit checksum over UTF-16 code units of `ringKey`. */
function ringKeyChecksum32(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Serialises mutable `EcologyGrid` state (`stepIndex`, `current`, `damageQ16`) to little-endian bytes. */
export function encodeEcologyState(grid: Readonly<EcologyGrid>): Uint8Array {
  const { cols, rows, cellCount, speciesCount } = grid.layout;
  const abundanceCount = cellCount * speciesCount;
  const totalBytes = HEADER_BYTES + abundanceCount * 2 + cellCount * 2;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  view.setUint32(0, ECOLOGY_CODEC_MAGIC, true);
  view.setUint32(4, ECOLOGY_CODEC_VERSION, true);
  view.setUint32(8, cols, true);
  view.setUint32(12, rows, true);
  view.setUint32(16, speciesCount, true);
  view.setUint32(20, ringKeyChecksum32(grid.ringKey), true);
  view.setUint32(24, grid.stepIndex >>> 0, true);

  let offset = HEADER_BYTES;
  const cur = grid.current;
  for (let i = 0; i < abundanceCount; i++) {
    view.setUint16(offset, cur[i] as number, true);
    offset += 2;
  }
  const dmg = grid.damageQ16;
  for (let i = 0; i < cellCount; i++) {
    view.setUint16(offset, dmg[i] as number, true);
    offset += 2;
  }
  return out;
}

/**
 * Decodes `bytes` produced by `encodeEcologyState` into `target`.
 * Validates header, dimensions, species count, ringKey checksum, and exact payload byte length
 * before writing anything into `target` (never leaves `target` partially mutated on failure).
 */
export function decodeEcologyStateInto(bytes: Uint8Array, target: EcologyGrid): void {
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error(`decodeEcologyStateInto: truncated header (${bytes.byteLength} bytes)`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== ECOLOGY_CODEC_MAGIC) {
    throw new Error(`decodeEcologyStateInto: bad magic 0x${magic.toString(16)}`);
  }
  const version = view.getUint32(4, true);
  if (version !== ECOLOGY_CODEC_VERSION) {
    throw new Error(`decodeEcologyStateInto: unsupported version ${version}`);
  }
  const cols = view.getUint32(8, true);
  const rows = view.getUint32(12, true);
  const speciesCount = view.getUint32(16, true);
  const checksum = view.getUint32(20, true);
  const stepIndex = view.getUint32(24, true);

  const layout = target.layout;
  if (cols !== layout.cols || rows !== layout.rows || speciesCount !== layout.speciesCount) {
    throw new Error(
      `decodeEcologyStateInto: dimension mismatch got ${cols}x${rows}x${speciesCount}, expected ${layout.cols}x${layout.rows}x${layout.speciesCount}`,
    );
  }
  const expectedChecksum = ringKeyChecksum32(target.ringKey);
  if (checksum !== expectedChecksum) {
    throw new Error(
      `decodeEcologyStateInto: ringKey checksum mismatch 0x${checksum.toString(16)} !== 0x${expectedChecksum.toString(16)}`,
    );
  }
  const abundanceCount = layout.cellCount * layout.speciesCount;
  const expectedBytes = HEADER_BYTES + abundanceCount * 2 + layout.cellCount * 2;
  if (bytes.byteLength !== expectedBytes) {
    throw new Error(
      `decodeEcologyStateInto: payload length ${bytes.byteLength} !== expected ${expectedBytes}`,
    );
  }

  // Validation complete — commit atomically into `target`.
  let offset = HEADER_BYTES;
  const cur = target.current;
  for (let i = 0; i < abundanceCount; i++) {
    cur[i] = view.getUint16(offset, true);
    offset += 2;
  }
  const dmg = target.damageQ16;
  for (let i = 0; i < layout.cellCount; i++) {
    dmg[i] = view.getUint16(offset, true);
    offset += 2;
  }
  target.stepIndex = stepIndex;
}

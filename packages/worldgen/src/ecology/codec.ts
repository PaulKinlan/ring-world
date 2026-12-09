// Deterministic little-endian binary persistence codec for `EcologyGrid` (task worldgen-ecology-grid).
// Validates magic, version, grid dimensions, species count, full 64-bit `configHash`,
// and step-boundary state (`target.inStep === false`) before mutating `target` on decode.
import type { EcologyGrid } from './grid.ts';

/** 4-byte ASCII magic `'ECOL'` (little-endian uint32). */
export const ECOLOGY_CODEC_MAGIC = 0x4c4f4345;
export const ECOLOGY_CODEC_VERSION = 1;

const HEADER_BYTES = 32;
const FNV64_OFFSET = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const FNV64_MASK = 0xffffffffffffffffn;

const scratchF64Buf = new ArrayBuffer(8);
const scratchF64View = new DataView(scratchF64Buf);

function fnvMixByte(h: bigint, b: number): bigint {
  return ((h ^ BigInt(b & 0xff)) * FNV64_PRIME) & FNV64_MASK;
}

function fnvMixU32(h: bigint, v: number): bigint {
  const u = v >>> 0;
  let out = fnvMixByte(h, u);
  out = fnvMixByte(out, u >>> 8);
  out = fnvMixByte(out, u >>> 16);
  return fnvMixByte(out, u >>> 24);
}

function fnvMixF64(h: bigint, v: number): bigint {
  scratchF64View.setFloat64(0, Object.is(v, -0) ? 0 : v, true);
  const lo = scratchF64View.getUint32(0, true);
  const hi = scratchF64View.getUint32(4, true);
  return fnvMixU32(fnvMixU32(h, lo), hi);
}

function fnvMixStr(h: bigint, s: string): bigint {
  const str = typeof s === 'string' ? s : '';
  let out = fnvMixU32(h, str.length);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out = fnvMixByte(out, code & 0xff);
    out = fnvMixByte(out, code >>> 8);
  }
  return out;
}

/**
 * Deterministic 64-bit FNV-1a configuration fingerprint over `ringKey`, `layout`
 * (`cols`, `rows`, `speciesCount`), `stepGameS`, all `SeasonCycle` fields, and `foodWeb`
 * ordered species definitions and links.
 */
export function computeEcologyConfigHash(
  grid: Pick<EcologyGrid, 'ringKey' | 'layout' | 'stepGameS' | 'season' | 'foodWeb'>,
): bigint {
  if (
    !grid ||
    typeof grid !== 'object' ||
    !grid.layout ||
    typeof grid.layout !== 'object' ||
    !grid.season ||
    typeof grid.season !== 'object' ||
    !grid.foodWeb ||
    typeof grid.foodWeb !== 'object' ||
    !Array.isArray(grid.foodWeb.species) ||
    !Array.isArray(grid.foodWeb.links)
  ) {
    throw new RangeError('computeEcologyConfigHash: invalid grid');
  }
  let h = FNV64_OFFSET;
  h = fnvMixStr(h, grid.ringKey);
  h = fnvMixU32(h, grid.layout.cols);
  h = fnvMixU32(h, grid.layout.rows);
  h = fnvMixU32(h, grid.layout.speciesCount);
  h = fnvMixF64(h, grid.stepGameS);

  const s = grid.season;
  h = fnvMixStr(h, s.kind);
  h = fnvMixF64(h, s.periodGameS);
  h = fnvMixU32(h, s.phaseOffsetQ16);
  h = fnvMixF64(h, s.tempAmplitudeC);
  h = fnvMixU32(h, s.wetnessAmplitudeQ16);
  h = fnvMixU32(h, s.insolationAmplitudeQ16);

  const fw = grid.foodWeb;
  h = fnvMixU32(h, fw.species.length);
  for (let i = 0; i < fw.species.length; i++) {
    const sp = fw.species[i];
    if (!sp) continue;
    h = fnvMixU32(h, sp.speciesIndex);
    h = fnvMixStr(h, sp.id);
    h = fnvMixU32(h, sp.lineageIndex);
    h = fnvMixStr(h, sp.habitat);
    h = fnvMixStr(h, sp.role);
    h = fnvMixU32(h, sp.growthRateQ16);
    h = fnvMixU32(h, sp.mortalityRateQ16);
    h = fnvMixU32(h, sp.migrationRateQ16);
    h = fnvMixU32(h, sp.carryingScaleQ16);
    h = fnvMixF64(h, sp.optimalTempC);
    h = fnvMixF64(h, sp.tempToleranceC);
    h = fnvMixU32(h, sp.optimalWetnessQ16);
  }

  h = fnvMixU32(h, fw.links.length);
  for (let i = 0; i < fw.links.length; i++) {
    const link = fw.links[i];
    if (!link) continue;
    h = fnvMixU32(h, link.consumerSlot);
    h = fnvMixU32(h, link.resourceSlot);
    h = fnvMixU32(h, link.intakeRateQ16);
    h = fnvMixU32(h, link.efficiencyQ16);
  }
  return h;
}

/** Serialises mutable `EcologyGrid` state (`stepIndex`, `current`, `damageQ16`) to little-endian bytes. */
export function encodeEcologyState(grid: Readonly<EcologyGrid>): Uint8Array {
  if (!grid || typeof grid !== 'object' || !grid.layout || typeof grid.layout !== 'object') {
    throw new RangeError('encodeEcologyState: invalid grid');
  }
  if (grid.inStep) {
    throw new Error('encodeEcologyState: cannot encode while grid.inStep is true');
  }
  if (typeof grid.configHash !== 'bigint') {
    throw new RangeError('encodeEcologyState: invalid configHash');
  }
  const { cols, rows, cellCount, speciesCount } = grid.layout;
  if (
    !Number.isSafeInteger(cols) ||
    cols < 0 ||
    !Number.isSafeInteger(rows) ||
    rows < 0 ||
    !Number.isSafeInteger(cellCount) ||
    cellCount < 0 ||
    cellCount !== cols * rows ||
    !Number.isSafeInteger(speciesCount) ||
    speciesCount < 0
  ) {
    throw new RangeError('encodeEcologyState: invalid grid layout');
  }
  const abundanceCount = cellCount * speciesCount;
  const totalBytes = HEADER_BYTES + abundanceCount * 2 + cellCount * 2;
  if (!Number.isSafeInteger(abundanceCount) || !Number.isSafeInteger(totalBytes)) {
    throw new RangeError('encodeEcologyState: payload size overflow');
  }
  const cur = grid.current;
  const dmg = grid.damageQ16;
  if (!(cur instanceof Uint16Array) || cur.length < abundanceCount) {
    throw new RangeError('encodeEcologyState: grid.current buffer too short');
  }
  if (!(dmg instanceof Uint16Array) || dmg.length < cellCount) {
    throw new RangeError('encodeEcologyState: grid.damageQ16 buffer too short');
  }
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  view.setUint32(0, ECOLOGY_CODEC_MAGIC, true);
  view.setUint32(4, ECOLOGY_CODEC_VERSION, true);
  view.setUint32(8, cols, true);
  view.setUint32(12, rows, true);
  view.setUint32(16, speciesCount, true);
  view.setUint32(20, grid.stepIndex >>> 0, true);
  view.setBigUint64(24, grid.configHash, true);

  let offset = HEADER_BYTES;
  for (let i = 0; i < abundanceCount; i++) {
    view.setUint16(offset, cur[i] as number, true);
    offset += 2;
  }
  for (let i = 0; i < cellCount; i++) {
    view.setUint16(offset, dmg[i] as number, true);
    offset += 2;
  }
  return out;
}

/**
 * Decodes `bytes` produced by `encodeEcologyState` into `target`.
 * Validates `target.inStep === false`, header, dimensions, species count, full 64-bit `configHash`,
 * and exact payload byte length before writing anything into `target` (never leaves `target`
 * partially mutated on failure).
 */
export function decodeEcologyStateInto(bytes: Uint8Array, target: EcologyGrid): void {
  if (
    !target ||
    typeof target !== 'object' ||
    !target.layout ||
    typeof target.layout !== 'object'
  ) {
    throw new RangeError('decodeEcologyStateInto: invalid target grid');
  }
  if (target.inStep) {
    throw new Error('decodeEcologyStateInto: cannot decode while target.inStep is true');
  }
  if (typeof target.configHash !== 'bigint') {
    throw new RangeError('decodeEcologyStateInto: invalid target configHash');
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('decodeEcologyStateInto: bytes must be a Uint8Array');
  }
  if ((bytes.buffer as { detached?: boolean }).detached === true) {
    throw new RangeError('decodeEcologyStateInto: bytes buffer is detached');
  }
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
  const stepIndex = view.getUint32(20, true);
  const configHash = view.getBigUint64(24, true);

  const layout = target.layout;
  if (cols !== layout.cols || rows !== layout.rows || speciesCount !== layout.speciesCount) {
    throw new Error(
      `decodeEcologyStateInto: dimension mismatch got ${cols}x${rows}x${speciesCount}, expected ${layout.cols}x${layout.rows}x${layout.speciesCount}`,
    );
  }
  if (configHash !== target.configHash) {
    throw new Error(
      `decodeEcologyStateInto: configHash mismatch 0x${configHash.toString(16)} !== 0x${target.configHash.toString(16)}`,
    );
  }
  const abundanceCount = layout.cellCount * layout.speciesCount;
  const expectedBytes = HEADER_BYTES + abundanceCount * 2 + layout.cellCount * 2;
  if (
    !Number.isSafeInteger(abundanceCount) ||
    !Number.isSafeInteger(expectedBytes) ||
    bytes.byteLength !== expectedBytes
  ) {
    throw new Error(
      `decodeEcologyStateInto: payload length ${bytes.byteLength} !== expected ${expectedBytes}`,
    );
  }
  const cur = target.current;
  const dmg = target.damageQ16;
  if (!(cur instanceof Uint16Array) || cur.length < abundanceCount) {
    throw new RangeError('decodeEcologyStateInto: target.current buffer too short');
  }
  if (!(dmg instanceof Uint16Array) || dmg.length < layout.cellCount) {
    throw new RangeError('decodeEcologyStateInto: target.damageQ16 buffer too short');
  }

  // Validation complete — commit atomically into `target`.
  let offset = HEADER_BYTES;
  for (let i = 0; i < abundanceCount; i++) {
    cur[i] = view.getUint16(offset, true);
    offset += 2;
  }
  for (let i = 0; i < layout.cellCount; i++) {
    dmg[i] = view.getUint16(offset, true);
    offset += 2;
  }
  target.stepIndex = stepIndex;
}

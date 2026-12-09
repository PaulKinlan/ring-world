// Versioned little-endian binary codec for individual 16^3 sparse volume chunks
// (docs/tasks/m2-digging-volume.md). Validates exact byte lengths, version byte, reserved bits,
// and coordinate finiteness before touching caller state.
//
// Layout:
//   0      u8     version (VOLUME_CHUNK_FORMAT_VERSION = 1)
//   1      u8     flags   (bit 0: materialOverride payload present; bits 1..7 reserved = 0)
//   2      u16    0       (reserved)
//   4      u32    0       (reserved 8-byte alignment padding)
//   8      f64    cs      (wrapped circumferential chunk index, exact safe integer)
//  16      i32    cu      (across-ring chunk index)
//  20      i32    ch      (radial/height chunk index)
//  24      i8[4096]       quantised narrow-band SDF in [-127, 127]
//  4120    u8[4096]       optional materialOverride (present iff flags & 1)
import { VOLUME_CHUNK_CELL_COUNT, VOLUME_CHUNK_FORMAT_VERSION, VOLUME_SDF_MAX } from './types.ts';

export const VOLUME_CHUNK_HEADER_BYTES = 24;
export const VOLUME_CHUNK_FLAG_MATERIAL = 1;
const BASE_BYTES = VOLUME_CHUNK_HEADER_BYTES + VOLUME_CHUNK_CELL_COUNT; // 4,120
const WITH_MAT_BYTES = BASE_BYTES + VOLUME_CHUNK_CELL_COUNT; // 8,216
const INT32_MIN = -0x8000_0000;
const INT32_MAX = 0x7fff_ffff;

export interface DecodedVolumeChunk {
  readonly cs: number;
  readonly cu: number;
  readonly ch: number;
  readonly sdf: Int8Array;
  readonly material: Uint8Array | null;
}

/** Encodes one edited chunk into a standalone little-endian `ArrayBuffer`. */
export function encodeVolumeChunk(
  cs: number,
  cu: number,
  ch: number,
  sdf: Int8Array,
  material: Uint8Array | null,
): ArrayBuffer {
  if (!Number.isSafeInteger(cs)) {
    throw new RangeError(`volume chunk: invalid chunk s index ${cs}`);
  }
  const cleanCs = cs === 0 ? 0 : cs;
  if (!Number.isInteger(cu) || cu < INT32_MIN || cu > INT32_MAX) {
    throw new RangeError(`volume chunk: invalid chunk u index ${cu}`);
  }
  if (!Number.isInteger(ch) || ch < INT32_MIN || ch > INT32_MAX) {
    throw new RangeError(`volume chunk: invalid chunk h index ${ch}`);
  }
  if (!(sdf instanceof Int8Array) || sdf.length !== VOLUME_CHUNK_CELL_COUNT) {
    throw new RangeError(
      `volume chunk sdf length ${sdf instanceof Int8Array ? sdf.length : 'invalid'} !== ${VOLUME_CHUNK_CELL_COUNT}`,
    );
  }
  if (
    material !== null &&
    (!(material instanceof Uint8Array) || material.length !== VOLUME_CHUNK_CELL_COUNT)
  ) {
    throw new RangeError(
      `volume chunk material length ${material instanceof Uint8Array ? material.length : 'invalid'} !== ${VOLUME_CHUNK_CELL_COUNT}`,
    );
  }
  const hasMat = material !== null;
  const buf = new ArrayBuffer(hasMat ? WITH_MAT_BYTES : BASE_BYTES);
  const view = new DataView(buf);
  view.setUint8(0, VOLUME_CHUNK_FORMAT_VERSION);
  view.setUint8(1, hasMat ? VOLUME_CHUNK_FLAG_MATERIAL : 0);
  view.setUint16(2, 0, true);
  view.setUint32(4, 0, true);
  view.setFloat64(8, cleanCs, true);
  view.setInt32(16, cu, true);
  view.setInt32(20, ch, true);
  new Int8Array(buf, VOLUME_CHUNK_HEADER_BYTES, VOLUME_CHUNK_CELL_COUNT).set(sdf);
  if (material) {
    new Uint8Array(buf, BASE_BYTES, VOLUME_CHUNK_CELL_COUNT).set(material);
  }
  return buf;
}

/** Decodes and structurally validates a packed chunk buffer; throws `RangeError` if malformed. */
export function decodeVolumeChunk(buf: ArrayBuffer): DecodedVolumeChunk {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < VOLUME_CHUNK_HEADER_BYTES) {
    throw new RangeError('volume chunk: buffer too short');
  }
  let view: DataView;
  try {
    view = new DataView(buf);
  } catch {
    throw new RangeError('volume chunk: detached or invalid buffer');
  }
  const version = view.getUint8(0);
  if (version !== VOLUME_CHUNK_FORMAT_VERSION) {
    throw new RangeError(`volume chunk: unsupported version ${version}`);
  }
  const flags = view.getUint8(1);
  if ((flags & ~VOLUME_CHUNK_FLAG_MATERIAL) !== 0) {
    throw new RangeError(`volume chunk: unknown flags 0x${flags.toString(16)}`);
  }
  if (view.getUint16(2, true) !== 0 || view.getUint32(4, true) !== 0) {
    throw new RangeError('volume chunk: non-zero reserved header bytes');
  }
  const hasMat = (flags & VOLUME_CHUNK_FLAG_MATERIAL) !== 0;
  const expected = hasMat ? WITH_MAT_BYTES : BASE_BYTES;
  if (buf.byteLength !== expected) {
    throw new RangeError(`volume chunk: byte length ${buf.byteLength} !== ${expected}`);
  }
  const rawCs = view.getFloat64(8, true);
  if (!Number.isSafeInteger(rawCs)) {
    throw new RangeError(`volume chunk: invalid chunk s index ${rawCs}`);
  }
  const cs = rawCs === 0 ? 0 : rawCs;
  const cu = view.getInt32(16, true);
  const ch = view.getInt32(20, true);
  const sdf = new Int8Array(VOLUME_CHUNK_CELL_COUNT);
  const rawSdf = new Int8Array(buf, VOLUME_CHUNK_HEADER_BYTES, VOLUME_CHUNK_CELL_COUNT);
  for (let i = 0; i < VOLUME_CHUNK_CELL_COUNT; i++) {
    const q = rawSdf[i] as number;
    sdf[i] = Math.max(-VOLUME_SDF_MAX, q);
  }
  let material: Uint8Array | null = null;
  if (hasMat) {
    material = new Uint8Array(VOLUME_CHUNK_CELL_COUNT);
    material.set(new Uint8Array(buf, BASE_BYTES, VOLUME_CHUNK_CELL_COUNT));
  }
  return { cs, cu, ch, sdf, material };
}

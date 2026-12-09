// Spec-compliant Khronos KTX 2.0 binary writer and reader for 2D BC5 UNORM textures
// with ZLIB (RFC 1950, `KTX_SS_ZLIB = 3`) or uncompressed (`KTX_SS_NONE = 0`) mip payloads.
//
// Zero external dependencies: uses Node built-in `node:zlib` (`deflateSync` / `inflateSync`).
// In WebGPU browsers, `KTX_SS_ZLIB` payloads decompress natively via `DecompressionStream('deflate')`.
import { deflateSync, inflateSync } from 'node:zlib';

/** Standard 12-byte KTX 2.0 file identifier (`\xABKTX 20\xBB\r\n\x1A\n`). */
export const KTX2_IDENTIFIER = new Uint8Array([
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** Vulkan format enum for `VK_FORMAT_BC5_UNORM_BLOCK` (WebGPU `bc5-rg-unorm`). */
export const VK_FORMAT_BC5_UNORM_BLOCK = 141;

/** KTX 2.0 supercompression schemes (Table 2 of KTX 2.0 specification). */
export const KTX_SS_NONE = 0;
export const KTX_SS_ZSTANDARD = 2;
export const KTX_SS_ZLIB = 3;

// Khronos Data Format Descriptor (DFD) v1.3 constants verified from KTX-Software `khr_df.h`.
const KHR_DF_VENDORID_KHRONOS = 0;
const KHR_DF_KHR_DESCRIPTORTYPE_BASICFORMAT = 0;
const KHR_DF_VERSIONNUMBER_1_3 = 2;
export const KHR_DF_MODEL_BC5 = 132;
const KHR_DF_PRIMARIES_UNSPECIFIED = 0;
const KHR_DF_TRANSFER_LINEAR = 1;
const KHR_DF_FLAG_ALPHA_STRAIGHT = 0;
const KHR_DF_CHANNEL_BC5_RED = 0;
const KHR_DF_CHANNEL_BC5_GREEN = 1;

const HEADER_BYTES = 80;
const LEVEL_INDEX_ENTRY_BYTES = 24;
const MAX_KTX2_DIM = 0xffff_ffff;
/** Safety cap on a single inflated mip level (256 MiB, well above 8K BC5) to stop ZLIB zip bombs. */
const MAX_KTX2_UNCOMPRESSED_LEVEL_BYTES = 256 * 1024 * 1024;

export interface Ktx2WriteOptions {
  width: number;
  height: number;
  vkFormat: number;
  /** Mip payloads ordered largest (level 0) to smallest (level N - 1). */
  levels: readonly Uint8Array[];
  /** `KTX_SS_ZLIB` (default) or `KTX_SS_NONE`. */
  supercompression?: typeof KTX_SS_NONE | typeof KTX_SS_ZLIB;
  /** Optional custom KVD entries (keys are sorted lexicographically by UTF-8 bytes). */
  metadata?: Record<string, string>;
}

export interface Ktx2LevelInfo {
  byteOffset: number;
  byteLength: number;
  uncompressedByteLength: number;
  data: Uint8Array;
}

export interface ParsedKtx2 {
  vkFormat: number;
  typeSize: number;
  pixelWidth: number;
  pixelHeight: number;
  levelCount: number;
  supercompressionScheme: number;
  dfdColorModel: number;
  dfdTransferFunction: number;
  dfdBytesPlane0: number;
  metadata: Record<string, string>;
  /** Uncompressed mip payloads ordered largest (level 0) to smallest (level N - 1). */
  levels: Ktx2LevelInfo[];
}

function alignUp(n: number, align: number): number {
  const rem = n % align;
  return rem === 0 ? n : n + (align - rem);
}

/** Build a Khronos DFD v1.3 block for `VK_FORMAT_BC5_UNORM_BLOCK` (60 bytes total). */
function buildBc5UnormDfd(): Uint8Array {
  // 1 totalSize word + 6 basic header words + 2 samples * 4 words = 15 uint32s = 60 bytes.
  const totalBytes = 60;
  const blockBytes = 56;
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  let o = 0;
  const w32 = (v: number) => {
    view.setUint32(o, v >>> 0, true);
    o += 4;
  };

  // DFD totalSize
  w32(totalBytes);
  // Basic DFD word 0: vendorId (bits 0..16) | descriptorType (bits 17..31)
  w32(KHR_DF_VENDORID_KHRONOS | (KHR_DF_KHR_DESCRIPTORTYPE_BASICFORMAT << 17));
  // Basic DFD word 1: versionNumber (bits 0..15) | descriptorBlockSize (bits 16..31)
  w32(KHR_DF_VERSIONNUMBER_1_3 | (blockBytes << 16));
  // Basic DFD word 2: colorModel | colorPrimaries << 8 | transferFunction << 16 | flags << 24
  w32(
    KHR_DF_MODEL_BC5 |
      (KHR_DF_PRIMARIES_UNSPECIFIED << 8) |
      (KHR_DF_TRANSFER_LINEAR << 16) |
      (KHR_DF_FLAG_ALPHA_STRAIGHT << 24),
  );
  // Basic DFD word 3: texelBlockDimension0..3 (minus 1 -> 4x4x1x1 = 3,3,0,0)
  w32(3 | (3 << 8));
  // Basic DFD word 4: bytesPlane0..3 (16 bytes per 4x4 BC5 block)
  w32(16);
  // Basic DFD word 5: bytesPlane4..7
  w32(0);

  // Sample 0: BC5 RED (bitOffset = 0, bitLength = 63 [64 bits], channelType = 0)
  w32(0 | (63 << 16) | (KHR_DF_CHANNEL_BC5_RED << 24));
  w32(0); // samplePosition0..3
  w32(0); // sampleLower
  w32(0xffffffff); // sampleUpper (UNORM per Khronos dfdutils/createdfd.c)

  // Sample 1: BC5 GREEN (bitOffset = 64, bitLength = 63 [64 bits], channelType = 1)
  w32(64 | (63 << 16) | (KHR_DF_CHANNEL_BC5_GREEN << 24));
  w32(0);
  w32(0);
  w32(0xffffffff);

  return new Uint8Array(buf);
}

/** Encode KTX 2.0 Key/Value Data section sorted lexicographically by UTF-8 key bytes. */
function buildKvd(entries: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const pairs = Object.entries(entries)
    .map(([k, v]) => {
      if (typeof k !== 'string' || k.length === 0 || k.includes('\0')) {
        throw new RangeError(
          'writeKtx2: metadata keys must be non-empty strings without NUL bytes',
        );
      }
      if (typeof v !== 'string' || v.includes('\0')) {
        throw new RangeError(
          `writeKtx2: metadata value for "${k}" must be a string without NUL bytes`,
        );
      }
      return { keyBytes: enc.encode(k), valBytes: enc.encode(v) };
    })
    .sort((a, b) => {
      const len = Math.min(a.keyBytes.length, b.keyBytes.length);
      for (let i = 0; i < len; i++) {
        const diff = (a.keyBytes[i] ?? 0) - (b.keyBytes[i] ?? 0);
        if (diff !== 0) return diff;
      }
      return a.keyBytes.length - b.keyBytes.length;
    });

  let total = 0;
  for (const p of pairs) {
    // key + NUL + value + NUL (string values in KTX2 KVD are NUL-terminated)
    const kvLen = p.keyBytes.length + 1 + p.valBytes.length + 1;
    total += 4 + alignUp(kvLen, 4);
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let pos = 0;
  for (const p of pairs) {
    const kvLen = p.keyBytes.length + 1 + p.valBytes.length + 1;
    view.setUint32(pos, kvLen, true);
    pos += 4;
    out.set(p.keyBytes, pos);
    pos += p.keyBytes.length;
    out[pos++] = 0;
    out.set(p.valBytes, pos);
    pos += p.valBytes.length;
    out[pos++] = 0;
    pos = alignUp(pos, 4);
  }
  return out;
}

/** Write a complete KTX 2.0 container for a 2D `VK_FORMAT_BC5_UNORM_BLOCK` mipmap chain. */
export function writeKtx2(opts: Ktx2WriteOptions): Uint8Array {
  if (!opts || typeof opts !== 'object') {
    throw new TypeError('writeKtx2: options must be an object');
  }
  if (opts.vkFormat !== VK_FORMAT_BC5_UNORM_BLOCK) {
    throw new RangeError(`writeKtx2: unsupported vkFormat ${opts.vkFormat}`);
  }
  if (!Number.isSafeInteger(opts.width) || opts.width < 1 || opts.width > MAX_KTX2_DIM) {
    throw new RangeError(`writeKtx2: invalid width ${opts.width}`);
  }
  if (!Number.isSafeInteger(opts.height) || opts.height < 1 || opts.height > MAX_KTX2_DIM) {
    throw new RangeError(`writeKtx2: invalid height ${opts.height}`);
  }
  if (!Array.isArray(opts.levels) || opts.levels.length < 1) {
    throw new RangeError('writeKtx2: at least one mip level is required');
  }
  for (let i = 0; i < opts.levels.length; i++) {
    if (!(opts.levels[i] instanceof Uint8Array)) {
      throw new TypeError(`writeKtx2: level ${i} must be a Uint8Array`);
    }
  }
  if (
    opts.metadata !== undefined &&
    (typeof opts.metadata !== 'object' || opts.metadata === null || Array.isArray(opts.metadata))
  ) {
    throw new TypeError('writeKtx2: metadata must be a plain record');
  }

  const scheme = opts.supercompression ?? KTX_SS_ZLIB;
  if (scheme !== KTX_SS_NONE && scheme !== KTX_SS_ZLIB) {
    throw new RangeError(`writeKtx2: unsupported supercompression scheme ${String(scheme)}`);
  }
  const dfd = buildBc5UnormDfd();
  const kvd = buildKvd({
    KTXorientation: 'rd',
    KTXwriter: 'arcward-surface-packer 1.0',
    ...opts.metadata,
  });

  const levelCount = opts.levels.length;
  const compressedLevels = opts.levels.map((raw) =>
    scheme === KTX_SS_ZLIB ? new Uint8Array(deflateSync(raw, { level: 9 })) : raw,
  );

  // Header (80) + Level Index (24 * levelCount) -> DFD (4-byte aligned) -> KVD (4-byte aligned)
  const levelIndexEnd = HEADER_BYTES + levelCount * LEVEL_INDEX_ENTRY_BYTES;
  const dfdByteOffset = alignUp(levelIndexEnd, 4);
  const dfdByteLength = dfd.byteLength;
  const kvdByteOffset = kvd.byteLength > 0 ? alignUp(dfdByteOffset + dfdByteLength, 4) : 0;
  const kvdByteLength = kvd.byteLength;
  const sgdByteOffset = 0;
  const sgdByteLength = 0;

  // Per KTX 2.0 spec §3.10: level payloads are stored smallest (levelCount - 1) to largest (0).
  // Uncompressed levels align to lcm(texelBlockSize=16, 4) = 16 bytes; supercompressed levels
  // (supercompressionScheme != 0) MUST use alignment 1 (contiguous, zero gap between levels).
  const levelAlign = scheme === KTX_SS_NONE ? 16 : 1;
  let cursor =
    kvdByteLength > 0
      ? alignUp(kvdByteOffset + kvdByteLength, levelAlign)
      : alignUp(dfdByteOffset + dfdByteLength, levelAlign);

  const offsets = new Array<number>(levelCount);
  for (let lvl = levelCount - 1; lvl >= 0; lvl--) {
    cursor = alignUp(cursor, levelAlign);
    offsets[lvl] = cursor;
    cursor += (compressedLevels[lvl] as Uint8Array).byteLength;
  }

  const out = new Uint8Array(cursor);
  const view = new DataView(out.buffer);

  // 80-byte KTX 2.0 header.
  out.set(KTX2_IDENTIFIER, 0);
  view.setUint32(12, opts.vkFormat, true); // vkFormat
  view.setUint32(16, 1, true); // typeSize (MUST be 1 for *_BLOCK formats)
  view.setUint32(20, opts.width, true); // pixelWidth
  view.setUint32(24, opts.height, true); // pixelHeight
  view.setUint32(28, 0, true); // pixelDepth (0 for 2D)
  view.setUint32(32, 0, true); // layerCount (0 for non-array)
  view.setUint32(36, 1, true); // faceCount (1 for 2D)
  view.setUint32(40, levelCount, true); // levelCount
  view.setUint32(44, scheme, true); // supercompressionScheme
  view.setUint32(48, dfdByteOffset, true);
  view.setUint32(52, dfdByteLength, true);
  view.setUint32(56, kvdByteOffset, true);
  view.setUint32(60, kvdByteLength, true);
  view.setBigUint64(64, BigInt(sgdByteOffset), true);
  view.setBigUint64(72, BigInt(sgdByteLength), true);

  // Level index (ordered largest lvl=0 to smallest lvl=levelCount-1).
  for (let lvl = 0; lvl < levelCount; lvl++) {
    const entryOff = HEADER_BYTES + lvl * LEVEL_INDEX_ENTRY_BYTES;
    const comp = compressedLevels[lvl] as Uint8Array;
    const raw = opts.levels[lvl] as Uint8Array;
    view.setBigUint64(entryOff, BigInt(offsets[lvl] ?? 0), true);
    view.setBigUint64(entryOff + 8, BigInt(comp.byteLength), true);
    view.setBigUint64(entryOff + 16, BigInt(raw.byteLength), true);
  }

  // DFD & KVD.
  out.set(dfd, dfdByteOffset);
  if (kvdByteLength > 0) {
    out.set(kvd, kvdByteOffset);
  }

  // Level payloads (smallest to largest).
  for (let lvl = levelCount - 1; lvl >= 0; lvl--) {
    out.set(compressedLevels[lvl] as Uint8Array, offsets[lvl] ?? 0);
  }

  return out;
}

/** Parse and validate a KTX 2.0 container, inflating `KTX_SS_ZLIB` mip payloads. */
export function parseKtx2(bytes: Uint8Array): ParsedKtx2 {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('parseKtx2: expected Uint8Array');
  }
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error(`parseKtx2: file too small (${bytes.byteLength} bytes)`);
  }
  for (let i = 0; i < KTX2_IDENTIFIER.length; i++) {
    if (bytes[i] !== KTX2_IDENTIFIER[i]) {
      throw new Error('parseKtx2: invalid KTX 2.0 magic identifier');
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vkFormat = view.getUint32(12, true);
  const typeSize = view.getUint32(16, true);
  const pixelWidth = view.getUint32(20, true);
  const pixelHeight = view.getUint32(24, true);
  const levelCount = Math.max(1, view.getUint32(40, true));
  const supercompressionScheme = view.getUint32(44, true);
  const dfdByteOffset = view.getUint32(48, true);
  const dfdByteLength = view.getUint32(52, true);
  const kvdByteOffset = view.getUint32(56, true);
  const kvdByteLength = view.getUint32(60, true);

  if (pixelWidth < 1 || pixelHeight < 1) {
    throw new Error(`parseKtx2: invalid dimensions ${pixelWidth}x${pixelHeight}`);
  }
  const levelIndexEnd = HEADER_BYTES + levelCount * LEVEL_INDEX_ENTRY_BYTES;
  if (levelIndexEnd > bytes.byteLength) {
    throw new Error(`parseKtx2: level index (${levelCount} levels) exceeds file length`);
  }
  if (
    dfdByteOffset < levelIndexEnd ||
    dfdByteLength < 28 ||
    dfdByteOffset + dfdByteLength > bytes.byteLength
  ) {
    throw new Error('parseKtx2: DFD out of bounds');
  }
  if (kvdByteLength > 0 && kvdByteOffset + kvdByteLength > bytes.byteLength) {
    throw new Error('parseKtx2: KVD out of bounds');
  }
  const dfdWord2 = view.getUint32(dfdByteOffset + 12, true);
  const dfdColorModel = dfdWord2 & 0xff;
  const dfdTransferFunction = (dfdWord2 >>> 16) & 0xff;
  const dfdBytesPlane0 = view.getUint32(dfdByteOffset + 20, true) & 0xff;

  const metadata: Record<string, string> = {};
  if (kvdByteLength > 0) {
    if (kvdByteOffset < HEADER_BYTES) {
      throw new Error('parseKtx2: KVD overlaps header');
    }
    if (kvdByteOffset < levelIndexEnd) {
      throw new Error('parseKtx2: KVD overlaps level index');
    }
    const dec = new TextDecoder();
    let pos = kvdByteOffset;
    const end = kvdByteOffset + kvdByteLength;
    while (pos + 4 <= end) {
      const kvLen = view.getUint32(pos, true);
      pos += 4;
      if (pos + kvLen > end) {
        throw new Error(`parseKtx2: KVD entry length ${kvLen} exceeds KVD bounds`);
      }
      const slice = bytes.subarray(pos, pos + kvLen);
      const nulIdx = slice.indexOf(0);
      if (nulIdx > 0) {
        const key = dec.decode(slice.subarray(0, nulIdx));
        let valEnd = slice.length;
        if (valEnd > nulIdx + 1 && slice[valEnd - 1] === 0) valEnd--;
        const val = dec.decode(slice.subarray(nulIdx + 1, valEnd));
        // Define as an own data property so keys like "__proto__" cannot mutate prototypes.
        Object.defineProperty(metadata, key, {
          value: val,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      pos = alignUp(pos + kvLen, 4);
    }
  }

  const levels: Ktx2LevelInfo[] = [];
  for (let lvl = 0; lvl < levelCount; lvl++) {
    const entryOff = HEADER_BYTES + lvl * LEVEL_INDEX_ENTRY_BYTES;
    const byteOffsetBig = view.getBigUint64(entryOff, true);
    const byteLengthBig = view.getBigUint64(entryOff + 8, true);
    const uncompressedBig = view.getBigUint64(entryOff + 16, true);
    const byteOffset = Number(byteOffsetBig);
    const byteLength = Number(byteLengthBig);
    const uncompressedByteLength = Number(uncompressedBig);
    if (
      !Number.isSafeInteger(byteOffset) ||
      !Number.isSafeInteger(byteLength) ||
      !Number.isSafeInteger(uncompressedByteLength) ||
      byteOffset < levelIndexEnd ||
      byteOffset + byteLength > bytes.byteLength
    ) {
      throw new Error(`parseKtx2: level ${lvl} out of bounds`);
    }
    if (uncompressedByteLength > MAX_KTX2_UNCOMPRESSED_LEVEL_BYTES) {
      throw new Error(
        `parseKtx2: level ${lvl} uncompressed size ${uncompressedByteLength} exceeds limit`,
      );
    }
    const payload = bytes.subarray(byteOffset, byteOffset + byteLength);
    let data: Uint8Array;
    if (supercompressionScheme === KTX_SS_NONE) {
      data = payload;
    } else if (supercompressionScheme === KTX_SS_ZLIB) {
      data = new Uint8Array(
        inflateSync(payload, { maxOutputLength: Math.max(1, uncompressedByteLength) }),
      );
    } else {
      throw new Error(`parseKtx2: unsupported supercompressionScheme ${supercompressionScheme}`);
    }
    if (data.byteLength !== uncompressedByteLength) {
      throw new Error(
        `parseKtx2: level ${lvl} decompressed length ${data.byteLength} != expected ${uncompressedByteLength}`,
      );
    }
    levels.push({ byteOffset, byteLength, uncompressedByteLength, data });
  }

  return {
    vkFormat,
    typeSize,
    pixelWidth,
    pixelHeight,
    levelCount,
    supercompressionScheme,
    dfdColorModel,
    dfdTransferFunction,
    dfdBytesPlane0,
    metadata,
    levels,
  };
}

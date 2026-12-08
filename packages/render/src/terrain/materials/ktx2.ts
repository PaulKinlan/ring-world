// Minimal runtime Khronos KTX 2.0 decoder for 2D `VK_FORMAT_BC5_UNORM_BLOCK` mipmap chains
// (`bc5-rg-unorm`) with ZLIB supercompression (`KTX_SS_ZLIB = 3`) or uncompressed payloads
// (`KTX_SS_NONE = 0`). Uses standard Web `DecompressionStream('deflate')` with zero dependencies
// and zero Node-only imports so it runs identically in browsers, workers, and Node >= 22.

const KTX2_IDENTIFIER = new Uint8Array([
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** Vulkan format enum for `VK_FORMAT_BC5_UNORM_BLOCK` (WebGPU `bc5-rg-unorm`). */
export const VK_FORMAT_BC5_UNORM_BLOCK = 141;
export const KTX_SS_NONE = 0;
export const KTX_SS_ZLIB = 3;
const KHR_DF_MODEL_BC5 = 132;
const BC5_BLOCK_BYTES = 16;
const HEADER_BYTES = 80;
const LEVEL_INDEX_ENTRY_BYTES = 24;

export interface Ktx2LevelDescriptor {
  readonly level: number;
  readonly width: number;
  readonly height: number;
  readonly blocksWide: number;
  readonly blocksHigh: number;
  readonly bytesPerRow: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly uncompressedByteLength: number;
}

export interface Ktx2Bc5Header {
  readonly vkFormat: typeof VK_FORMAT_BC5_UNORM_BLOCK;
  readonly width: number;
  readonly height: number;
  readonly levelCount: number;
  readonly supercompressionScheme: typeof KTX_SS_NONE | typeof KTX_SS_ZLIB;
  readonly levels: readonly Ktx2LevelDescriptor[];
}

export interface Ktx2Bc5Level extends Ktx2LevelDescriptor {
  readonly data: Uint8Array<ArrayBuffer>;
}

export interface ParsedKtx2Bc5 extends Ktx2Bc5Header {
  readonly levels: readonly Ktx2Bc5Level[];
}

/** Computes dimensions and BC5 block storage layout for mip `level`. */
export function ktx2Bc5MipLayout(
  baseWidth: number,
  baseHeight: number,
  level: number,
): {
  width: number;
  height: number;
  blocksWide: number;
  blocksHigh: number;
  bytesPerRow: number;
  byteLength: number;
} {
  const shift = Number.isFinite(level) ? Math.max(0, Math.floor(level)) : 0;
  const safeW = Number.isFinite(baseWidth) ? Math.max(1, Math.floor(baseWidth)) : 1;
  const safeH = Number.isFinite(baseHeight) ? Math.max(1, Math.floor(baseHeight)) : 1;
  const width = shift >= 32 ? 1 : Math.max(1, safeW >>> shift);
  const height = shift >= 32 ? 1 : Math.max(1, safeH >>> shift);
  const blocksWide = Math.max(1, Math.ceil(width / 4));
  const blocksHigh = Math.max(1, Math.ceil(height / 4));
  const bytesPerRow = blocksWide * BC5_BLOCK_BYTES;
  return {
    width,
    height,
    blocksWide,
    blocksHigh,
    bytesPerRow,
    byteLength: bytesPerRow * blocksHigh,
  };
}

/** Synchronously validates a 2D BC5 UNORM KTX 2.0 header and level index table. */
export function parseKtx2Bc5Header(bytes: Uint8Array): Ktx2Bc5Header {
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error(`parseKtx2Bc5: buffer too small (${bytes.byteLength} bytes)`);
  }
  for (let i = 0; i < KTX2_IDENTIFIER.length; i++) {
    if (bytes[i] !== KTX2_IDENTIFIER[i]) {
      throw new Error('parseKtx2Bc5: invalid KTX 2.0 identifier');
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vkFormat = view.getUint32(12, true);
  if (vkFormat !== VK_FORMAT_BC5_UNORM_BLOCK) {
    throw new Error(`parseKtx2Bc5: unsupported vkFormat ${vkFormat} (expected 141 BC5_UNORM)`);
  }
  const typeSize = view.getUint32(16, true);
  if (typeSize !== 1) {
    throw new Error(`parseKtx2Bc5: invalid typeSize ${typeSize} for BC5`);
  }
  const width = view.getUint32(20, true);
  const height = view.getUint32(24, true);
  const pixelDepth = view.getUint32(28, true);
  const layerCount = view.getUint32(32, true);
  const faceCount = view.getUint32(36, true);
  const levelCount = Math.max(1, view.getUint32(40, true));
  const supercompressionScheme = view.getUint32(44, true);
  const dfdByteOffset = view.getUint32(48, true);
  const dfdByteLength = view.getUint32(52, true);

  if (width < 1 || height < 1 || pixelDepth !== 0 || layerCount > 1 || faceCount !== 1) {
    throw new Error(
      `parseKtx2Bc5: expected non-empty 2D texture, got ${width}x${height}x${pixelDepth} layers=${layerCount} faces=${faceCount}`,
    );
  }
  if (supercompressionScheme !== KTX_SS_NONE && supercompressionScheme !== KTX_SS_ZLIB) {
    throw new Error(
      `parseKtx2Bc5: unsupported supercompressionScheme ${supercompressionScheme} (expected 0 or 3)`,
    );
  }
  const maxLevels = Math.floor(Math.log2(Math.max(width, height))) + 1;
  if (levelCount > maxLevels) {
    throw new Error(
      `parseKtx2Bc5: levelCount ${levelCount} exceeds max mip chain ${maxLevels} for ${width}x${height}`,
    );
  }
  if (HEADER_BYTES + levelCount * LEVEL_INDEX_ENTRY_BYTES > bytes.byteLength) {
    throw new Error(`parseKtx2Bc5: level index (${levelCount} levels) exceeds buffer length`);
  }
  if (dfdByteLength < 28 || dfdByteOffset + dfdByteLength > bytes.byteLength) {
    throw new Error('parseKtx2Bc5: DFD block out of bounds');
  }
  const dfdColorModel = view.getUint32(dfdByteOffset + 12, true) & 0xff;
  const dfdBytesPlane0 = view.getUint32(dfdByteOffset + 20, true) & 0xff;
  if (dfdColorModel !== KHR_DF_MODEL_BC5 || dfdBytesPlane0 !== BC5_BLOCK_BYTES) {
    throw new Error(
      `parseKtx2Bc5: DFD mismatch (colorModel=${dfdColorModel}, bytesPlane0=${dfdBytesPlane0})`,
    );
  }

  const levels: Ktx2LevelDescriptor[] = [];
  for (let level = 0; level < levelCount; level++) {
    const off = HEADER_BYTES + level * LEVEL_INDEX_ENTRY_BYTES;
    const rawOffset = view.getBigUint64(off, true);
    const rawLen = view.getBigUint64(off + 8, true);
    const rawUncomp = view.getBigUint64(off + 16, true);
    const byteOffset = Number(rawOffset);
    const byteLength = Number(rawLen);
    const uncompressedByteLength = Number(rawUncomp);
    if (
      !Number.isSafeInteger(byteOffset) ||
      !Number.isSafeInteger(byteLength) ||
      !Number.isSafeInteger(uncompressedByteLength) ||
      byteOffset + byteLength > bytes.byteLength
    ) {
      throw new Error(`parseKtx2Bc5: mip ${level} payload exceeds buffer length`);
    }
    const layout = ktx2Bc5MipLayout(width, height, level);
    if (uncompressedByteLength !== layout.byteLength) {
      throw new Error(
        `parseKtx2Bc5: mip ${level} uncompressed length ${uncompressedByteLength} != expected ${layout.byteLength}`,
      );
    }
    levels.push({
      level,
      width: layout.width,
      height: layout.height,
      blocksWide: layout.blocksWide,
      blocksHigh: layout.blocksHigh,
      bytesPerRow: layout.bytesPerRow,
      byteOffset,
      byteLength,
      uncompressedByteLength,
    });
  }

  return {
    vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
    width,
    height,
    levelCount,
    supercompressionScheme,
    levels,
  };
}

async function inflateZlib(
  compressed: Uint8Array,
  expectedBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  // Copy slice into a standalone ArrayBuffer so SharedArrayBuffer-backed views also work cleanly.
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const writePromise = writer.write(copy).then(() => writer.close());
  // Attach a no-op rejection handler upfront so malformed zlib streams that reject reader.read()
  // before `await writePromise` cannot trigger an unhandled rejection.
  writePromise.catch(() => {});
  const reader = ds.readable.getReader();
  const out = new Uint8Array(expectedBytes);
  let cursor = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (cursor + value.byteLength > expectedBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`parseKtx2Bc5: inflated payload exceeded expected ${expectedBytes} bytes`);
      }
      out.set(value, cursor);
      cursor += value.byteLength;
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }
  if (cursor !== expectedBytes) {
    throw new Error(`parseKtx2Bc5: inflated ${cursor} bytes, expected ${expectedBytes}`);
  }
  return out;
}

/** Parses and inflates all mip levels of a 2D `VK_FORMAT_BC5_UNORM_BLOCK` KTX 2.0 payload. */
export async function parseKtx2Bc5(bytes: Uint8Array): Promise<ParsedKtx2Bc5> {
  const header = parseKtx2Bc5Header(bytes);
  const levels = await Promise.all(
    header.levels.map(async (desc): Promise<Ktx2Bc5Level> => {
      const slice = bytes.subarray(desc.byteOffset, desc.byteOffset + desc.byteLength);
      let data: Uint8Array<ArrayBuffer>;
      if (header.supercompressionScheme === KTX_SS_NONE) {
        if (slice.byteLength !== desc.uncompressedByteLength) {
          throw new Error(
            `parseKtx2Bc5: uncompressed mip length ${slice.byteLength} does not match expected ${desc.uncompressedByteLength} bytes`,
          );
        }
        data = new Uint8Array(slice.byteLength);
        data.set(slice);
      } else {
        data = await inflateZlib(slice, desc.uncompressedByteLength);
      }
      return { ...desc, data };
    }),
  );
  return { ...header, levels };
}

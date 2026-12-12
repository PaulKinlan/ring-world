// Minimal zero-dependency 8-bit PNG decoder/encoder and RGBA image comparison for visual regression checks.
import { deflateSync, inflateSync } from 'node:zlib';

export interface RgbaImage {
  width: number;
  height: number;
  /** Tightly packed RGBA bytes (length = width * height * 4). */
  data: Uint8Array;
}

export interface CompareOptions {
  /** Maximum per-channel difference (0-255) allowed before a pixel counts as changed. Default: 16. */
  channelThreshold?: number;
  /** Maximum fraction of changed pixels allowed (0-1). Default: 0.02 (2%). */
  maxDiffRatio?: number;
}

export interface CompareResult {
  width: number;
  height: number;
  totalPixels: number;
  diffPixels: number;
  diffRatio: number;
  meanAbsDiff: number;
  maxChannelDiff: number;
  passed: boolean;
  /** Visualization image: dimmed grayscale background with changed pixels highlighted in magenta. */
  diffImage: RgbaImage;
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_DIM = 16_384;
const MAX_PNG_PIXELS = 67_108_864;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function byteAt(buf: Uint8Array | Uint32Array, idx: number): number {
  return buf[idx] ?? 0;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = (byteAt(CRC_TABLE, (c ^ byteAt(bytes, i)) & 0xff) ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return (
    ((byteAt(buf, offset) << 24) |
      (byteAt(buf, offset + 1) << 16) |
      (byteAt(buf, offset + 2) << 8) |
      byteAt(buf, offset + 3)) >>>
    0
  );
}

function writeU32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterScanlines(
  raw: Uint8Array,
  width: number,
  height: number,
  bpp: number,
): Uint8Array {
  const stride = width * bpp;
  const expected = height * (stride + 1);
  if (raw.length < expected) {
    throw new Error(`PNG decompressed buffer truncated (${raw.length} < ${expected})`);
  }
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const inRow = y * (stride + 1);
    const outRow = y * stride;
    const prevRow = (y - 1) * stride;
    const filter = byteAt(raw, inRow);
    for (let x = 0; x < stride; x++) {
      const val = byteAt(raw, inRow + 1 + x);
      const left = x >= bpp ? byteAt(out, outRow + x - bpp) : 0;
      const up = y > 0 ? byteAt(out, prevRow + x) : 0;
      const upLeft = y > 0 && x >= bpp ? byteAt(out, prevRow + x - bpp) : 0;
      let recon = val;
      switch (filter) {
        case 0:
          break;
        case 1:
          recon = (val + left) & 0xff;
          break;
        case 2:
          recon = (val + up) & 0xff;
          break;
        case 3:
          recon = (val + ((left + up) >>> 1)) & 0xff;
          break;
        case 4:
          recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG filter type ${filter}`);
      }
      out[outRow + x] = recon;
    }
  }
  return out;
}

/** Decodes an 8-bit non-interlaced RGB or RGBA PNG buffer into RGBA pixels. */
export function decodePng(bytes: Uint8Array): RgbaImage {
  if (bytes.length < PNG_SIGNATURE.length) {
    throw new Error('Invalid PNG: buffer shorter than signature');
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature');
    }
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let sawIhdr = false;
  const idatChunks: Uint8Array[] = [];
  let offset = PNG_SIGNATURE.length;

  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset);
    const type = String.fromCharCode(
      byteAt(bytes, offset + 4),
      byteAt(bytes, offset + 5),
      byteAt(bytes, offset + 6),
      byteAt(bytes, offset + 7),
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`Invalid PNG chunk "${type}": truncated`);
    }
    const chunkData = bytes.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR') {
      if (sawIhdr || idatChunks.length > 0) {
        throw new Error('Invalid PNG: duplicate or misplaced IHDR chunk');
      }
      if (chunkData.length !== 13) {
        throw new Error(`Invalid PNG IHDR length ${chunkData.length} (expected 13)`);
      }
      sawIhdr = true;
      width = readU32BE(chunkData, 0);
      height = readU32BE(chunkData, 4);
      bitDepth = byteAt(chunkData, 8);
      colorType = byteAt(chunkData, 9);
      const interlace = byteAt(chunkData, 12);
      if (
        width <= 0 ||
        height <= 0 ||
        width > MAX_PNG_DIM ||
        height > MAX_PNG_DIM ||
        width * height > MAX_PNG_PIXELS
      ) {
        throw new Error(`Invalid PNG dimensions ${width}x${height}`);
      }
      if (bitDepth !== 8) {
        throw new Error(`Unsupported PNG bit depth ${bitDepth} (expected 8)`);
      }
      if (colorType !== 2 && colorType !== 6) {
        throw new Error(`Unsupported PNG color type ${colorType} (expected RGB=2 or RGBA=6)`);
      }
      if (interlace !== 0) {
        throw new Error('Interlaced PNGs are not supported');
      }
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (!sawIhdr || width <= 0 || height <= 0 || idatChunks.length === 0) {
    throw new Error('Invalid PNG: missing IHDR dimensions or IDAT chunks');
  }

  const totalIdat = idatChunks.reduce((acc, c) => acc + c.length, 0);
  const compressed = new Uint8Array(totalIdat);
  let pos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, pos);
    pos += chunk.length;
  }

  const bpp = colorType === 6 ? 4 : 3;
  const maxOutputLength = height * (width * bpp + 1);
  const inflated = new Uint8Array(inflateSync(compressed, { maxOutputLength }));
  const pixels = unfilterScanlines(inflated, width, height, bpp);

  if (colorType === 6) {
    return { width, height, data: pixels };
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
    rgba[j] = byteAt(pixels, i);
    rgba[j + 1] = byteAt(pixels, i + 1);
    rgba[j + 2] = byteAt(pixels, i + 2);
    rgba[j + 3] = 255;
  }
  return { width, height, data: rgba };
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeU32BE(out, 0, data.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  writeU32BE(out, 8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Encodes an RGBA image as an 8-bit PNG buffer. */
export function encodePng(image: RgbaImage): Uint8Array {
  const { width, height, data } = image;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_PNG_DIM ||
    height > MAX_PNG_DIM ||
    width * height > MAX_PNG_PIXELS
  ) {
    throw new Error(`Invalid RGBA dimensions ${width}x${height}`);
  }
  const expected = width * height * 4;
  if (data.length !== expected) {
    throw new Error(`RGBA buffer length mismatch (${data.length} !== ${expected})`);
  }

  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // default filter method
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const outRow = y * (stride + 1);
    raw[outRow] = 0; // filter None
    raw.set(data.subarray(y * stride, (y + 1) * stride), outRow + 1);
  }
  const compressed = new Uint8Array(deflateSync(raw));

  const chunks = [
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', new Uint8Array(0)),
  ];
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Compares two RGBA images and produces pixel diff metrics plus a highlight diff image. */
export function compareRgba(
  actual: RgbaImage,
  expected: RgbaImage,
  options: CompareOptions = {},
): CompareResult {
  if (
    !Number.isSafeInteger(actual.width) ||
    !Number.isSafeInteger(actual.height) ||
    actual.width <= 0 ||
    actual.height <= 0
  ) {
    throw new Error(`Invalid actual RGBA dimensions ${actual.width}x${actual.height}`);
  }
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(
      `Image size mismatch: actual ${actual.width}x${actual.height} vs baseline ${expected.width}x${expected.height}`,
    );
  }

  const channelThreshold =
    options.channelThreshold !== undefined &&
    Number.isFinite(options.channelThreshold) &&
    options.channelThreshold >= 0
      ? options.channelThreshold
      : 16;
  const maxDiffRatio =
    options.maxDiffRatio !== undefined && Number.isFinite(options.maxDiffRatio)
      ? Math.max(0, Math.min(1, options.maxDiffRatio))
      : 0.02;
  const { width, height } = actual;
  const totalPixels = width * height;
  const expectedBytes = totalPixels * 4;
  if (actual.data.length < expectedBytes || expected.data.length < expectedBytes) {
    throw new Error(
      `RGBA buffer truncated: actual=${actual.data.length}, expected=${expected.data.length}, needed=${expectedBytes}`,
    );
  }
  const diffData = new Uint8Array(expectedBytes);

  let diffPixels = 0;
  let absDiffSum = 0;
  let maxChannelDiff = 0;

  for (let p = 0; p < totalPixels; p++) {
    const idx = p * 4;
    const ar = byteAt(actual.data, idx);
    const ag = byteAt(actual.data, idx + 1);
    const ab = byteAt(actual.data, idx + 2);
    const dr = Math.abs(ar - byteAt(expected.data, idx));
    const dg = Math.abs(ag - byteAt(expected.data, idx + 1));
    const db = Math.abs(ab - byteAt(expected.data, idx + 2));
    const maxC = Math.max(dr, dg, db);
    absDiffSum += dr + dg + db;
    if (maxC > maxChannelDiff) maxChannelDiff = maxC;

    if (maxC > channelThreshold) {
      diffPixels++;
      diffData[idx] = 255;
      diffData[idx + 1] = 48;
      diffData[idx + 2] = 196;
      diffData[idx + 3] = 255;
    } else {
      const luma = Math.round((ar * 0.299 + ag * 0.587 + ab * 0.114) * 0.4);
      diffData[idx] = luma;
      diffData[idx + 1] = luma;
      diffData[idx + 2] = luma;
      diffData[idx + 3] = 255;
    }
  }

  const diffRatio = totalPixels > 0 ? diffPixels / totalPixels : 0;
  const meanAbsDiff = totalPixels > 0 ? absDiffSum / (totalPixels * 3) : 0;

  return {
    width,
    height,
    totalPixels,
    diffPixels,
    diffRatio,
    meanAbsDiff,
    maxChannelDiff,
    passed: diffRatio <= maxDiffRatio,
    diffImage: { width, height, data: diffData },
  };
}

export interface UniformFrameCheck {
  /** True when every pixel in the image shares the exact same RGB triple (for example, a solid black compositor frame). */
  uniform: boolean;
  /** First pixel's RGB triple (0-255), or `[0, 0, 0]` for empty images. */
  rgb: readonly [number, number, number];
}

/**
 * Checks whether an RGBA image is a single flat solid colour across all pixels (#5355).
 * Exits on the first differing pixel, so non-uniform rendered scenes return in O(1) pixels.
 */
export function inspectUniformFrame(image: RgbaImage): UniformFrameCheck {
  const totalPixels = image.width * image.height;
  const expectedBytes = totalPixels * 4;
  if (image.data.length < expectedBytes) {
    throw new Error(`RGBA buffer truncated: actual=${image.data.length}, needed=${expectedBytes}`);
  }
  if (totalPixels <= 0) {
    return { uniform: true, rgb: [0, 0, 0] };
  }
  const r0 = byteAt(image.data, 0);
  const g0 = byteAt(image.data, 1);
  const b0 = byteAt(image.data, 2);
  for (let idx = 4; idx < expectedBytes; idx += 4) {
    if (
      byteAt(image.data, idx) !== r0 ||
      byteAt(image.data, idx + 1) !== g0 ||
      byteAt(image.data, idx + 2) !== b0
    ) {
      return { uniform: false, rgb: [r0, g0, b0] };
    }
  }
  return { uniform: true, rgb: [r0, g0, b0] };
}

/**
 * Refuses solid single-colour compositor captures (such as solid black frames when Dawn presents
 * on SwiftShader while Viz/ANGLE is on a different Vulkan ICD, #5340 / #5355) before comparing
 * or writing `--update` baselines.
 */
export function assertNonUniformCapture(
  image: RgbaImage,
  sceneId: string,
  adapterLabel: string,
): void {
  const check = inspectUniformFrame(image);
  if (check.uniform) {
    const [r, g, b] = check.rgb;
    throw new Error(
      `captured solid rgb(${r}, ${g}, ${b}) compositor frame for ${sceneId} (${adapterLabel}); refusing to compare or update baseline — check that Dawn and the compositor share the same Vulkan/SwiftShader driver (#5340, #5355)`,
    );
  }
}

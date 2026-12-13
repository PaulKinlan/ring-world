// Pure-Node PNG decoder (8/16-bit non-interlaced types 0/2/3/4/6) and square RGB24 resampler,
// with optional `ffmpeg` transcode fallback for JPEG/WebP plates. Zero external npm deps.
import { execFileSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import { NanoBananaError } from './types.ts';

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_DIM = 4096;
const MAX_DECODED_BYTES = 64 * 1024 * 1024;

interface DecodedPngImage {
  readonly width: number;
  readonly height: number;
  readonly rgb24: Uint8Array;
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIG.byteLength) return false;
  for (let i = 0; i < PNG_SIG.byteLength; i++) {
    if (bytes[i] !== PNG_SIG[i]) return false;
  }
  return true;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Decodes a PNG byte buffer into tightly packed RGB24 (`width * height * 3`) pixels. */
export function decodePngToRgb24(
  pngBytes: Uint8Array,
  alphaBackgroundRgb: readonly [number, number, number] = [128, 128, 128],
): DecodedPngImage {
  if (!(pngBytes instanceof Uint8Array) || !isPngBytes(pngBytes)) {
    throw new NanoBananaError('DECODE_ERROR', 'invalid PNG signature');
  }

  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let seenIhdr = false;
  let seenIend = false;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);

  while (off + 12 <= pngBytes.byteLength) {
    const len = dv.getUint32(off, false);
    const type = String.fromCharCode(
      pngBytes[off + 4] ?? 0,
      pngBytes[off + 5] ?? 0,
      pngBytes[off + 6] ?? 0,
      pngBytes[off + 7] ?? 0,
    );
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > pngBytes.byteLength) {
      throw new NanoBananaError('DECODE_ERROR', `truncated PNG chunk '${type}'`);
    }
    const payload = pngBytes.subarray(dataStart, dataEnd);
    off = dataEnd + 4;

    if (type === 'IHDR') {
      if (len !== 13 || seenIhdr) {
        throw new NanoBananaError('DECODE_ERROR', 'invalid PNG IHDR chunk');
      }
      seenIhdr = true;
      width = dv.getUint32(dataStart, false);
      height = dv.getUint32(dataStart + 4, false);
      bitDepth = payload[8] ?? 0;
      colorType = payload[9] ?? 0;
      const comp = payload[10] ?? 0;
      const filter = payload[11] ?? 0;
      const interlace = payload[12] ?? 0;
      if (
        width < 1 ||
        height < 1 ||
        width > MAX_PNG_DIM ||
        height > MAX_PNG_DIM ||
        comp !== 0 ||
        filter !== 0 ||
        interlace !== 0
      ) {
        throw new NanoBananaError(
          'DECODE_ERROR',
          `unsupported PNG header (${width}x${height}, comp=${comp}, filter=${filter}, interlace=${interlace})`,
        );
      }
      if (bitDepth !== 8 && bitDepth !== 16) {
        throw new NanoBananaError('DECODE_ERROR', `unsupported PNG bitDepth ${bitDepth}`);
      }
      if (![0, 2, 3, 4, 6].includes(colorType)) {
        throw new NanoBananaError('DECODE_ERROR', `unsupported PNG colorType ${colorType}`);
      }
      if (colorType === 3 && bitDepth !== 8) {
        throw new NanoBananaError('DECODE_ERROR', 'indexed PNG must use bitDepth=8');
      }
    } else if (type === 'PLTE') {
      if (len === 0 || len % 3 !== 0) {
        throw new NanoBananaError('DECODE_ERROR', 'invalid PNG PLTE chunk');
      }
      palette = payload;
    } else if (type === 'tRNS') {
      trns = payload;
    } else if (type === 'IDAT') {
      idatChunks.push(payload);
    } else if (type === 'IEND') {
      seenIend = true;
      break;
    }
  }

  if (!seenIhdr || !seenIend || idatChunks.length === 0) {
    throw new NanoBananaError('DECODE_ERROR', 'missing required PNG IHDR/IDAT/IEND chunks');
  }
  if (colorType === 3 && !palette) {
    throw new NanoBananaError('DECODE_ERROR', 'indexed PNG missing PLTE chunk');
  }

  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const bytesPerChannel = bitDepth >> 3;
  const bpp = channels * bytesPerChannel;
  const stride = width * bpp;
  const expectedRawBytes = height * (stride + 1);
  if (expectedRawBytes > MAX_DECODED_BYTES) {
    throw new NanoBananaError('DECODE_ERROR', 'PNG exceeds maximum decoded byte limit');
  }

  const totalIdat = idatChunks.reduce((s, c) => s + c.byteLength, 0);
  const compressed = new Uint8Array(totalIdat);
  let pos = 0;
  for (const c of idatChunks) {
    compressed.set(c, pos);
    pos += c.byteLength;
  }

  let raw: Buffer;
  try {
    raw = inflateSync(compressed, { maxOutputLength: expectedRawBytes + 1024 });
  } catch (err) {
    throw new NanoBananaError(
      'DECODE_ERROR',
      `PNG inflate failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (raw.byteLength < expectedRawBytes) {
    throw new NanoBananaError(
      'DECODE_ERROR',
      `PNG scanline data too short (${raw.byteLength} < ${expectedRawBytes})`,
    );
  }

  const scanlines = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const srcOff = y * (stride + 1);
    const dstOff = y * stride;
    const prevOff = (y - 1) * stride;
    const filterType = raw[srcOff] ?? 0;

    for (let x = 0; x < stride; x++) {
      const val = raw[srcOff + 1 + x] ?? 0;
      const a = x >= bpp ? (scanlines[dstOff + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (scanlines[prevOff + x] ?? 0) : 0;
      const c = y > 0 && x >= bpp ? (scanlines[prevOff + x - bpp] ?? 0) : 0;

      let recon: number;
      if (filterType === 0) recon = val;
      else if (filterType === 1) recon = (val + a) & 0xff;
      else if (filterType === 2) recon = (val + b) & 0xff;
      else if (filterType === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else throw new NanoBananaError('DECODE_ERROR', `unsupported PNG filter type ${filterType}`);
      scanlines[dstOff + x] = recon;
    }
  }

  const [bgR, bgG, bgB] = alphaBackgroundRgb;
  const rgb24 = new Uint8Array(width * height * 3);
  const readSample = (byteOff: number): number =>
    bytesPerChannel === 1
      ? (scanlines[byteOff] ?? 0)
      : Math.round((((scanlines[byteOff] ?? 0) << 8) | (scanlines[byteOff + 1] ?? 0)) / 257);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sOff = (y * width + x) * bpp;
      const dOff = (y * width + x) * 3;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 255;

      if (colorType === 0) {
        r = g = b = readSample(sOff);
      } else if (colorType === 2) {
        r = readSample(sOff);
        g = readSample(sOff + bytesPerChannel);
        b = readSample(sOff + 2 * bytesPerChannel);
      } else if (colorType === 3 && palette) {
        const idx = scanlines[sOff] ?? 0;
        const pOff = idx * 3;
        r = palette[pOff] ?? 0;
        g = palette[pOff + 1] ?? 0;
        b = palette[pOff + 2] ?? 0;
        if (trns && idx < trns.byteLength) a = trns[idx] ?? 255;
      } else if (colorType === 4) {
        r = g = b = readSample(sOff);
        a = readSample(sOff + bytesPerChannel);
      } else {
        r = readSample(sOff);
        g = readSample(sOff + bytesPerChannel);
        b = readSample(sOff + 2 * bytesPerChannel);
        a = readSample(sOff + 3 * bytesPerChannel);
      }

      if (a < 255) {
        const t = a / 255;
        const inv = 1 - t;
        r = Math.round(r * t + bgR * inv);
        g = Math.round(g * t + bgG * inv);
        b = Math.round(b * t + bgB * inv);
      }
      rgb24[dOff] = r;
      rgb24[dOff + 1] = g;
      rgb24[dOff + 2] = b;
    }
  }

  return { width, height, rgb24 };
}

/** Deterministic bilinear resampler from arbitrary `srcWidth x srcHeight` RGB24 to square `dstSize x dstSize`. */
export function resizeRgb24Bilinear(
  srcRgb: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  dstSize: number,
): Uint8Array {
  if (srcWidth === dstSize && srcHeight === dstSize) {
    return new Uint8Array(srcRgb);
  }
  const out = new Uint8Array(dstSize * dstSize * 3);
  const scaleX = srcWidth / dstSize;
  const scaleY = srcHeight / dstSize;

  for (let y = 0; y < dstSize; y++) {
    const sy = Math.max(0, Math.min(srcHeight - 1, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcHeight - 1, y0 + 1);
    const ty = sy - y0;

    for (let x = 0; x < dstSize; x++) {
      const sx = Math.max(0, Math.min(srcWidth - 1, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcWidth - 1, x0 + 1);
      const tx = sx - x0;

      const i00 = (y0 * srcWidth + x0) * 3;
      const i10 = (y0 * srcWidth + x1) * 3;
      const i01 = (y1 * srcWidth + x0) * 3;
      const i11 = (y1 * srcWidth + x1) * 3;
      const d = (y * dstSize + x) * 3;

      for (let c = 0; c < 3; c++) {
        const top = (srcRgb[i00 + c] ?? 0) * (1 - tx) + (srcRgb[i10 + c] ?? 0) * tx;
        const bot = (srcRgb[i01 + c] ?? 0) * (1 - tx) + (srcRgb[i11 + c] ?? 0) * tx;
        out[d + c] = Math.round(top * (1 - ty) + bot * ty);
      }
    }
  }
  return out;
}

/**
 * Decodes PNG directly in pure Node (or JPEG/WebP via `ffmpeg` if installed) and resizes
 * to square `targetSize x targetSize` RGB24 pixels.
 */
export function decodeImageToSquareRgb24(
  imageBytes: Uint8Array,
  targetSize: number,
  opts: {
    readonly mimeType?: string;
    readonly alphaBackgroundRgb?: readonly [number, number, number];
  } = {},
): Uint8Array {
  if (
    !Number.isSafeInteger(targetSize) ||
    targetSize < 16 ||
    targetSize > MAX_PNG_DIM ||
    (targetSize & (targetSize - 1)) !== 0
  ) {
    throw new NanoBananaError(
      'INVALID_INPUT',
      `targetSize must be a power of 2 between 16 and ${MAX_PNG_DIM}, got ${targetSize}`,
    );
  }
  if (isPngBytes(imageBytes)) {
    const decoded = decodePngToRgb24(imageBytes, opts.alphaBackgroundRgb);
    return resizeRgb24Bilinear(decoded.rgb24, decoded.width, decoded.height, targetSize);
  }

  // Fallback for JPEG/WebP via local `ffmpeg` when available.
  try {
    const out = execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'image2pipe',
        '-i',
        'pipe:0',
        '-vf',
        `scale=${targetSize}:${targetSize}:flags=area`,
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ],
      {
        input: Buffer.from(imageBytes),
        maxBuffer: targetSize * targetSize * 3 + 4096,
      },
    );
    if (out.byteLength !== targetSize * targetSize * 3) {
      throw new NanoBananaError(
        'DECODE_ERROR',
        `ffmpeg produced ${out.byteLength} bytes, expected ${targetSize * targetSize * 3}`,
      );
    }
    return new Uint8Array(out);
  } catch (err) {
    if (err instanceof NanoBananaError) throw err;
    const hint = opts.mimeType ? ` (${opts.mimeType})` : '';
    throw new NanoBananaError(
      'DECODE_ERROR',
      `failed to decode non-PNG image${hint}: provide a PNG image or ensure ffmpeg is installed`,
    );
  }
}

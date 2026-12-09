// Deterministic RGB8 PNG writer and header validator for uncompressed fallback textures.
// Zero external dependencies (uses Node built-in `node:zlib` and exact IEEE CRC-32),
// zero timestamps or ancillary chunks -> byte-identical output on every run.
import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** PNG specification (§11.2.2) maximum width/height (`2^31 - 1`). */
const MAX_PNG_DIM = 0x7fff_ffff;

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(typeBytes: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) {
    c = (CRC_TABLE[(c ^ (typeBytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  for (let i = 0; i < data.length; i++) {
    c = (CRC_TABLE[(c ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(typeBytes, data), false);
  return out;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Encode packed RGB24 pixels (`width * height * 3` bytes) into a deterministic,
 * adaptive-filtered 8-bit RGB PNG (colour type 2, no alpha channel -> zero
 * `premultiplyAlpha` issues in WebGPU `createImageBitmap`).
 */
export function writeRgbPng(rgb: Uint8Array, width: number, height: number): Uint8Array {
  if (!(rgb instanceof Uint8Array)) {
    throw new TypeError('writeRgbPng: expected Uint8Array');
  }
  if (
    !Number.isSafeInteger(width) ||
    width < 1 ||
    width > MAX_PNG_DIM ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    height > MAX_PNG_DIM
  ) {
    throw new RangeError(`writeRgbPng: invalid dimensions ${width}x${height}`);
  }
  const expectedBytes = width * height * 3;
  if (!Number.isSafeInteger(expectedBytes) || rgb.byteLength !== expectedBytes) {
    throw new RangeError(`writeRgbPng: expected ${expectedBytes} bytes, got ${rgb.byteLength}`);
  }
  const stride = width * 3;
  const filtered = new Uint8Array(height * (1 + stride));
  const cand = [
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
  ] as const;

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    const prevOff = (y - 1) * stride;
    const sums = [0, 0, 0, 0, 0];

    for (let x = 0; x < stride; x++) {
      const cur = rgb[rowOff + x] ?? 0;
      const a = x >= 3 ? (rgb[rowOff + x - 3] ?? 0) : 0;
      const b = y > 0 ? (rgb[prevOff + x] ?? 0) : 0;
      const c = y > 0 && x >= 3 ? (rgb[prevOff + x - 3] ?? 0) : 0;

      const f0 = cur;
      const f1 = (cur - a) & 0xff;
      const f2 = (cur - b) & 0xff;
      const f3 = (cur - ((a + b) >> 1)) & 0xff;
      const f4 = (cur - paethPredictor(a, b, c)) & 0xff;

      cand[0][x] = f0;
      cand[1][x] = f1;
      cand[2][x] = f2;
      cand[3][x] = f3;
      cand[4][x] = f4;

      sums[0] = (sums[0] ?? 0) + (f0 < 128 ? f0 : 256 - f0);
      sums[1] = (sums[1] ?? 0) + (f1 < 128 ? f1 : 256 - f1);
      sums[2] = (sums[2] ?? 0) + (f2 < 128 ? f2 : 256 - f2);
      sums[3] = (sums[3] ?? 0) + (f3 < 128 ? f3 : 256 - f3);
      sums[4] = (sums[4] ?? 0) + (f4 < 128 ? f4 : 256 - f4);
    }

    let bestF = 0;
    let bestS = sums[0] ?? 0;
    for (let f = 1; f < 5; f++) {
      const s = sums[f] ?? 0;
      if (s < bestS) {
        bestS = s;
        bestF = f;
      }
    }
    const dstOff = y * (1 + stride);
    filtered[dstOff] = bestF;
    filtered.set(cand[bestF] as Uint8Array, dstOff + 1);
  }

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // colour type: truecolour RGB (no alpha)
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace

  const idatBytes = new Uint8Array(deflateSync(filtered, { level: 9 }));
  const ihdr = makeChunk('IHDR', ihdrData);
  const idat = makeChunk('IDAT', idatBytes);
  const iend = makeChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    PNG_SIGNATURE.byteLength + ihdr.byteLength + idat.byteLength + iend.byteLength,
  );
  let pos = 0;
  out.set(PNG_SIGNATURE, pos);
  pos += PNG_SIGNATURE.byteLength;
  out.set(ihdr, pos);
  pos += ihdr.byteLength;
  out.set(idat, pos);
  pos += idat.byteLength;
  out.set(iend, pos);
  return out;
}

export interface PngHeaderInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
}

/** Validate PNG signature, IHDR/IDAT/IEND structure, and CRC-32 checksums. */
export function verifyPng(bytes: Uint8Array): PngHeaderInfo {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('verifyPng: expected Uint8Array');
  }
  if (bytes.byteLength < 33) {
    throw new Error(`verifyPng: file too small (${bytes.byteLength} bytes)`);
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('verifyPng: invalid PNG signature');
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  let pos = 8;
  let chunkIndex = 0;
  let info: PngHeaderInfo | null = null;
  let seenIdat = false;
  let seenIend = false;

  while (pos + 12 <= bytes.byteLength) {
    const len = view.getUint32(pos, false);
    const typeBytes = bytes.subarray(pos + 4, pos + 8);
    const type = dec.decode(typeBytes);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.byteLength) {
      throw new Error(`verifyPng: truncated chunk ${type}`);
    }
    const data = bytes.subarray(dataStart, dataEnd);
    const expectedCrc = view.getUint32(dataEnd, false);
    const actualCrc = crc32(typeBytes, data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`verifyPng: CRC mismatch on chunk ${type}`);
    }
    if (chunkIndex === 0 && type !== 'IHDR') {
      throw new Error(`verifyPng: first chunk must be IHDR, got ${type}`);
    }
    if (type === 'IHDR') {
      if (info !== null) {
        throw new Error('verifyPng: duplicate IHDR chunk');
      }
      if (data.byteLength !== 13) {
        throw new Error(`verifyPng: invalid IHDR length ${data.byteLength} (expected 13)`);
      }
      const iv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const width = iv.getUint32(0, false);
      const height = iv.getUint32(4, false);
      if (width < 1 || width > MAX_PNG_DIM || height < 1 || height > MAX_PNG_DIM) {
        throw new Error(`verifyPng: invalid IHDR dimensions ${width}x${height}`);
      }
      info = {
        width,
        height,
        bitDepth: data[8] ?? 0,
        colorType: data[9] ?? 0,
      };
    } else if (type === 'IDAT') {
      if (!info) {
        throw new Error('verifyPng: IDAT before IHDR');
      }
      seenIdat = true;
    } else if (type === 'IEND') {
      if (data.byteLength !== 0) {
        throw new Error(`verifyPng: non-empty IEND chunk (${data.byteLength} bytes)`);
      }
      seenIend = true;
      pos = dataEnd + 4;
      if (pos !== bytes.byteLength) {
        throw new Error(`verifyPng: trailing ${bytes.byteLength - pos} bytes after IEND`);
      }
      break;
    }
    pos = dataEnd + 4;
    chunkIndex++;
  }

  if (!info || !seenIdat || !seenIend) {
    throw new Error('verifyPng: missing required IHDR, IDAT, or IEND chunk');
  }
  return info;
}

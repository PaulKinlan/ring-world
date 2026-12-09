// Pure sizing and readback row-unpacking helpers for one-shot clean frame capture (#251).

/** Default upper bound (px) on either output dimension for one-shot postcard readback. */
export const DEFAULT_CAPTURE_MAX_DIM = 4096;

/** WebGPU requires `copyTextureToBuffer` `bytesPerRow` to be a multiple of 256 bytes. */
const COPY_BYTES_PER_ROW_ALIGN = 256;

export interface CaptureDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * Computes scaled one-shot capture dimensions clamped to `min(maxDim, maxTextureDim)` while
 * preserving aspect ratio.
 */
export function computeCaptureDimensions(
  baseWidth: number,
  baseHeight: number,
  scale: 1 | 2 = 1,
  maxDim: number = DEFAULT_CAPTURE_MAX_DIM,
  maxTextureDim: number = DEFAULT_CAPTURE_MAX_DIM,
): CaptureDimensions {
  if (
    !(baseWidth > 0 && baseHeight > 0 && Number.isFinite(baseWidth) && Number.isFinite(baseHeight))
  ) {
    throw new RangeError(`capture base dimensions must be positive (${baseWidth}×${baseHeight})`);
  }
  const safeScale = scale === 2 ? 2 : 1;
  const safeMaxDim = maxDim > 0 && Number.isFinite(maxDim) ? maxDim : DEFAULT_CAPTURE_MAX_DIM;
  const safeTexDim =
    maxTextureDim > 0 && Number.isFinite(maxTextureDim) ? maxTextureDim : DEFAULT_CAPTURE_MAX_DIM;
  const limit = Math.max(1, Math.floor(Math.min(safeMaxDim, safeTexDim)));
  const longest = Math.max(baseWidth, baseHeight);
  const scaledLongest = longest * safeScale;
  if (Number.isFinite(scaledLongest) && scaledLongest <= limit) {
    return {
      width: Math.min(limit, Math.max(1, Math.round(baseWidth * safeScale))),
      height: Math.min(limit, Math.max(1, Math.round(baseHeight * safeScale))),
    };
  }
  return {
    width: Math.min(limit, Math.max(1, Math.round((baseWidth / longest) * limit))),
    height: Math.min(limit, Math.max(1, Math.round((baseHeight / longest) * limit))),
  };
}

/** Smallest 256-byte-aligned row stride holding `width` 4-byte pixels. */
export function alignedBytesPerRow(width: number): number {
  if (!Number.isSafeInteger(width) || width <= 0) {
    throw new RangeError(`alignedBytesPerRow width must be a positive integer (${width})`);
  }
  const aligned = Math.ceil((width * 4) / COPY_BYTES_PER_ROW_ALIGN) * COPY_BYTES_PER_ROW_ALIGN;
  if (!Number.isSafeInteger(aligned)) {
    throw new RangeError(`alignedBytesPerRow overflow for width (${width})`);
  }
  return aligned;
}

/**
 * Copies padded GPU staging rows into a tightly packed `width * height * 4` RGBA8 buffer,
 * swizzling B and R channels when the source surface uses a `bgra*` texture format.
 */
export function unpackReadbackRows(
  src: Uint8Array,
  width: number,
  height: number,
  bytesPerRow: number,
  bgra: boolean,
): Uint8Array<ArrayBuffer> {
  if (!(src instanceof Uint8Array)) {
    throw new RangeError('unpackReadbackRows src must be a Uint8Array');
  }
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError(
      `unpackReadbackRows dimensions must be positive integers (${width}×${height})`,
    );
  }
  const rowBytes = width * 4;
  if (!Number.isSafeInteger(rowBytes)) {
    throw new RangeError(`unpackReadbackRows rowBytes overflow (${width})`);
  }
  if (!Number.isSafeInteger(bytesPerRow) || bytesPerRow < rowBytes) {
    throw new RangeError(`bytesPerRow (${bytesPerRow}) is smaller than rowBytes (${rowBytes})`);
  }
  const totalOutBytes = rowBytes * height;
  const minSrcBytes = (height - 1) * bytesPerRow + rowBytes;
  if (!Number.isSafeInteger(totalOutBytes) || !Number.isSafeInteger(minSrcBytes)) {
    throw new RangeError(`unpackReadbackRows byte size overflow (${width}×${height})`);
  }
  if (src.byteLength < minSrcBytes) {
    throw new RangeError(
      `readback buffer too small (${src.byteLength} bytes < required ${minSrcBytes})`,
    );
  }
  const out = new Uint8Array(new ArrayBuffer(totalOutBytes));
  if (!bgra) {
    for (let y = 0; y < height; y++) {
      const start = y * bytesPerRow;
      out.set(src.subarray(start, start + rowBytes), y * rowBytes);
    }
    return out;
  }
  for (let y = 0; y < height; y++) {
    let i = y * bytesPerRow;
    let o = y * rowBytes;
    const end = o + rowBytes;
    while (o < end) {
      out[o] = src[i + 2] ?? 0;
      out[o + 1] = src[i + 1] ?? 0;
      out[o + 2] = src[i] ?? 0;
      out[o + 3] = src[i + 3] ?? 0;
      i += 4;
      o += 4;
    }
  }
  return out;
}

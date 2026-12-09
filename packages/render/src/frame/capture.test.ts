import { describe, expect, it } from 'vitest';
import { alignedBytesPerRow, computeCaptureDimensions, unpackReadbackRows } from './capture.ts';

describe('one-shot frame capture helpers (#251)', () => {
  it('scales dimensions cleanly and clamps against maxDim and maxTextureDim', () => {
    expect(computeCaptureDimensions(1280, 720, 1)).toEqual({ width: 1280, height: 720 });
    expect(computeCaptureDimensions(1280, 720, 2)).toEqual({ width: 2560, height: 1440 });
    expect(computeCaptureDimensions(3840, 2160, 2, 4096, 8192)).toEqual({
      width: 4096,
      height: 2304,
    });
    expect(computeCaptureDimensions(1280, 720, 2, 4096, 2000)).toEqual({
      width: 2000,
      height: 1125,
    });
    expect(computeCaptureDimensions(600, 1200, 2, 1800, 4096)).toEqual({
      width: 900,
      height: 1800,
    });
    expect(() => computeCaptureDimensions(0, 720, 1)).toThrow(RangeError);
    expect(() => computeCaptureDimensions(1280, Number.NaN, 2)).toThrow(RangeError);
  });

  it('rounds row strides up to WebGPU 256-byte alignment', () => {
    expect(alignedBytesPerRow(1)).toBe(256);
    expect(alignedBytesPerRow(64)).toBe(256);
    expect(alignedBytesPerRow(65)).toBe(512);
    expect(alignedBytesPerRow(320)).toBe(1280);
  });

  it('unpacks padded rgba rows and swizzles bgra rows into tightly packed rgba8', () => {
    const stride = 256;
    const src = new Uint8Array(stride * 2);
    // Row 0, pixel 0 & 1
    src.set([10, 20, 30, 255, 40, 50, 60, 128], 0);
    // Padding garbage ignored
    src.set([99, 99, 99, 99], 8);
    // Row 1, pixel 0 & 1
    src.set([70, 80, 90, 200, 110, 120, 130, 255], stride);

    const rgba = unpackReadbackRows(src, 2, 2, stride, false);
    expect(Array.from(rgba)).toEqual([
      10, 20, 30, 255, 40, 50, 60, 128, 70, 80, 90, 200, 110, 120, 130, 255,
    ]);
    expect(rgba.byteOffset).toBe(0);
    expect(rgba.buffer.byteLength).toBe(16);

    const fromBgra = unpackReadbackRows(src, 2, 2, stride, true);
    expect(Array.from(fromBgra)).toEqual([
      30, 20, 10, 255, 60, 50, 40, 128, 90, 80, 70, 200, 130, 120, 110, 255,
    ]);
    expect(() => unpackReadbackRows(src, 2, 2, 4, false)).toThrow(RangeError);
  });

  it('rejects non-finite, non-positive, and truncated readback inputs (#724)', () => {
    expect(() => alignedBytesPerRow(0)).toThrow(RangeError);
    expect(() => alignedBytesPerRow(-4)).toThrow(RangeError);
    expect(() => alignedBytesPerRow(1.5)).toThrow(RangeError);
    expect(() => alignedBytesPerRow(Number.NaN)).toThrow(RangeError);
    expect(() => alignedBytesPerRow(Number.POSITIVE_INFINITY)).toThrow(RangeError);

    const buf = new Uint8Array(512);
    expect(() => unpackReadbackRows(buf, 0, 2, 256, false)).toThrow(RangeError);
    expect(() => unpackReadbackRows(buf, 2, 0, 256, false)).toThrow(RangeError);
    expect(() => unpackReadbackRows(buf, Number.NaN, 2, 256, false)).toThrow(RangeError);
    expect(() => unpackReadbackRows(buf, 2, 2, Number.NaN, false)).toThrow(RangeError);
    // Truncated buffer: 2 rows at stride 256 require 256 + 8 = 264 bytes.
    expect(() => unpackReadbackRows(new Uint8Array(260), 2, 2, 256, false)).toThrow(RangeError);
    expect(() => unpackReadbackRows(new Uint8Array(260), 2, 2, 256, true)).toThrow(RangeError);
  });

  it('guards fractional/extreme capture limits and unsafe readback sizes (#2043)', () => {
    // Fractional maxDim must never round above maxDim.
    expect(computeCaptureDimensions(1000, 1000, 2, 100.6, 4096)).toEqual({
      width: 100,
      height: 100,
    });
    // Huge finite base dimensions must not underflow limit / longest to 0 -> 1x1.
    expect(computeCaptureDimensions(1e308, 1e308, 2, 4096, 4096)).toEqual({
      width: 4096,
      height: 4096,
    });
    expect(computeCaptureDimensions(1e308, 5e307, 1, 4096, 4096)).toEqual({
      width: 4096,
      height: 2048,
    });

    // Overflowing row strides and non-Uint8Array buffers throw RangeError.
    expect(() => alignedBytesPerRow(Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
    expect(() => unpackReadbackRows(null as unknown as Uint8Array, 2, 2, 256, false)).toThrow(
      RangeError,
    );
    expect(() =>
      unpackReadbackRows(
        new Uint8Array(512),
        Number.MAX_SAFE_INTEGER,
        1,
        Number.MAX_SAFE_INTEGER,
        false,
      ),
    ).toThrow(RangeError);
    expect(() =>
      unpackReadbackRows(new Uint8Array(512), 1_000_000_000, 1_000_000_000, 4_000_000_000, false),
    ).toThrow(RangeError);
  });
});

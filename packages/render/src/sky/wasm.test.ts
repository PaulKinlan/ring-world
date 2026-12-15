// Bit-exact parity, edge-case guards, workerd fallback, and @arcward/perfkit measureBudget checks
// for the hand-written WAT/WASM sky overview kernel (`packages/render/src/sky/`, issue #1900).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OverviewData, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAlbedoMipLevels,
  buildAlbedoMipLevelsTs,
  generateStandInOverview,
  generateStandInOverviewTs,
  prepareOverviewBand,
  prepareOverviewBandTs,
} from './overview.ts';
import { skyPresetById } from './presets.ts';
import {
  getSkyOverviewWasmBytes,
  isSkyOverviewWasmAvailable,
  runDownsampleOverviewBandWasm,
  setSkyOverviewWasmFallbackForTests,
} from './wasm.ts';

const skyDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(skyDir, 'wasm', 'build.ts');
const committedWasmPath = join(skyDir, 'wasm', 'overview-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

function assertOverviewExact(actual: OverviewData, expected: OverviewData, label: string): void {
  expect(actual.ringKey, `${label}: ringKey`).toBe(expected.ringKey);
  expect(actual.width, `${label}: width`).toBe(expected.width);
  expect(actual.height, `${label}: height`).toBe(expected.height);
  expect(actual.rows, `${label}: rows`).toEqual(expected.rows);
  expect(actual.albedo.length, `${label}: albedo.length`).toBe(expected.albedo.length);
  for (let i = 0; i < expected.albedo.length; i++) {
    if (actual.albedo[i] !== expected.albedo[i]) {
      throw new Error(
        `${label}: albedo mismatch at byte ${i}: actual=${actual.albedo[i]} expected=${expected.albedo[i]}`,
      );
    }
  }
  const aBits = new Int32Array(
    actual.heights.buffer,
    actual.heights.byteOffset,
    actual.heights.length,
  );
  const eBits = new Int32Array(
    expected.heights.buffer,
    expected.heights.byteOffset,
    expected.heights.length,
  );
  expect(aBits.length, `${label}: heights.length`).toBe(eBits.length);
  for (let i = 0; i < eBits.length; i++) {
    if (aBits[i] !== eBits[i]) {
      throw new Error(
        `${label}: height bits mismatch at ${i}: actual=${actual.heights[i]} expected=${expected.heights[i]}`,
      );
    }
  }
}

describe('render/sky overview WAT/WASM kernel (Node)', () => {
  afterEach(() => {
    setSkyOverviewWasmFallbackForTests(false);
  });

  it('ships a <= 4,096 B zero-import synchronous WebAssembly module matching overview-kernel.wasm', () => {
    const bytes = getSkyOverviewWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toEqual(
      expect.arrayContaining(['mem', 'genOverviewRows', 'downsampleBand', 'buildMipLevel']),
    );

    const committed = new Uint8Array(readFileSync(committedWasmPath));
    expect(Buffer.compare(bytes, committed)).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildScriptPath, '--check'], { stdio: 'pipe' });
    }

    const watSrc = readFileSync(join(skyDir, 'wasm', 'overview-kernel.wat'), 'utf8');
    expect(watSrc).toContain('f64x2.');
    expect(watSrc).toContain('i16x8.');
    expect(watSrc).toContain('v128.');

    expect(isSkyOverviewWasmAvailable()).toBe(true);
  });

  it('matches generateStandInOverviewTs bit-for-bit across presets, odd sizes, multi-chunk bands, and NaN guards', () => {
    for (const presetId of ['great', 'orbital', 'tuned', 'small', 'bishop'] as const) {
      const spec = skyPresetById(presetId).spec;
      // Non-power-of-two dimensions test fallback division in WAT; 256x32 exercises pow2 fast path.
      assertOverviewExact(
        generateStandInOverview(spec, 137, 17),
        generateStandInOverviewTs(spec, 137, 17),
        `${presetId}@137x17`,
      );
      assertOverviewExact(
        generateStandInOverview(spec, 256, 32),
        generateStandInOverviewTs(spec, 256, 32),
        `${presetId}@256x32`,
      );
    }

    // Odd / tiny / boundary widths exercise SIMD pair loop, odd-width tail, and mixed coastline pairs.
    const tuned = skyPresetById('tuned').spec;
    for (const w of [1, 2, 3, 5, 7, 17, 65, 257]) {
      assertOverviewExact(
        generateStandInOverview(tuned, w, 9),
        generateStandInOverviewTs(tuned, w, 9),
        `tuned@${w}x9-odd-boundary`,
      );
    }
    const mipBoundaryHeights = [1, 2, 3, 4, 5, 6, 7, 137];
    for (const w of mipBoundaryHeights) {
      const ov = generateStandInOverviewTs(tuned, w, 5);
      expect(buildAlbedoMipLevels(ov.albedo, w, 5)).toEqual(
        buildAlbedoMipLevelsTs(ov.albedo, w, 5),
      );
    }

    // Exercise chunked generation > MAX_CHUNK_TEXELS (262,144 texels -> 4096x70 = 286,720 texels).
    const great = skyPresetById('great').spec;
    assertOverviewExact(
      generateStandInOverview(great, 4096, 70),
      generateStandInOverviewTs(great, 4096, 70),
      'great@4096x70-chunked',
    );

    const badRing: RingSpec = {
      ...great,
      oceanFraction: Number.NaN,
      widthM: Number.NaN,
      circumferenceM: Number.POSITIVE_INFINITY,
    };
    assertOverviewExact(
      generateStandInOverview(badRing, 32, 8),
      generateStandInOverviewTs(badRing, 32, 8),
      'nan-ring@32x8',
    );
    assertOverviewExact(
      generateStandInOverview(great, Number.NaN, -3),
      generateStandInOverviewTs(great, Number.NaN, -3),
      'nan-dims',
    );
  });

  it('matches prepareOverviewBandTs bit-for-bit across downsample factors, NaN heights, and truncated buffers', () => {
    const great = skyPresetById('great').spec;
    const ov = generateStandInOverviewTs(great, 512, 16);

    for (const maxWidth of [512, 256, 128, 64, 32]) {
      const wasmBand = prepareOverviewBand(ov, maxWidth);
      const tsBand = prepareOverviewBandTs(ov, maxWidth);
      expect(wasmBand.width).toBe(tsBand.width);
      expect(wasmBand.height).toBe(tsBand.height);
      expect(wasmBand.rowStart).toBe(tsBand.rowStart);
      expect(wasmBand.rowCount).toBe(tsBand.rowCount);
      expect(wasmBand.albedo).toEqual(tsBand.albedo);
      expect(wasmBand.heightsF16).toEqual(tsBand.heightsF16);
    }

    // Edge cases: NaN/Infinity mixed in blocks, all-NaN block, partial rows, and truncated buffers.
    const mixedHeights = new Float32Array(32 * 4);
    for (let i = 0; i < mixedHeights.length; i++) {
      mixedHeights[i] =
        i % 5 === 0 ? Number.NaN : i % 7 === 0 ? Number.POSITIVE_INFINITY : i * 111 - 500;
    }
    mixedHeights[0] = Number.NaN;
    mixedHeights[1] = Number.NaN;
    mixedHeights[2] = Number.NaN;
    mixedHeights[3] = Number.NaN;

    const mixedData: OverviewData = {
      ringKey: 'mixed',
      width: 32,
      height: 8,
      rows: [2, 6],
      albedo: new Uint8Array(ov.albedo.subarray(0, 32 * 4 * 4)),
      heights: mixedHeights,
    };
    expect(prepareOverviewBand(mixedData, 8)).toEqual(prepareOverviewBandTs(mixedData, 8));

    // Truncated input buffers (< inW * rowCount) must yield identical zero/NaN padding behavior.
    const truncatedData: OverviewData = {
      ringKey: 'trunc',
      width: 32,
      height: 4,
      rows: [0, 4],
      albedo: new Uint8Array(53).fill(173),
      heights: new Float32Array(13).fill(777),
    };
    expect(prepareOverviewBand(truncatedData, 8)).toEqual(prepareOverviewBandTs(truncatedData, 8));
    expect(prepareOverviewBand(truncatedData, 64)).toEqual(
      prepareOverviewBandTs(truncatedData, 64),
    );
  });

  it('matches buildAlbedoMipLevelsTs bit-for-bit across pow2, odd/wrapping, 1x1, and truncated inputs', () => {
    const great = skyPresetById('great').spec;
    const ov = generateStandInOverviewTs(great, 256, 32);

    const wMips = buildAlbedoMipLevels(ov.albedo, 256, 32);
    const tMips = buildAlbedoMipLevelsTs(ov.albedo, 256, 32);
    expect(wMips.length).toBe(tMips.length);
    for (let i = 0; i < tMips.length; i++) {
      expect(wMips[i]?.width).toBe(tMips[i]?.width);
      expect(wMips[i]?.height).toBe(tMips[i]?.height);
      expect(wMips[i]?.data).toEqual(tMips[i]?.data);
    }

    // Odd dimensions exercise horizontal wrap and vertical clamping across multiple mip steps.
    const oddAlbedo = new Uint8Array(15 * 7 * 4);
    for (let i = 0; i < oddAlbedo.length; i++) oddAlbedo[i] = (i * 37 + 11) & 0xff;
    const wOdd = buildAlbedoMipLevels(oddAlbedo, 15, 7);
    const tOdd = buildAlbedoMipLevelsTs(oddAlbedo, 15, 7);
    expect(wOdd).toEqual(tOdd);

    expect(buildAlbedoMipLevels(new Uint8Array(4), 1, 1)).toEqual([]);
    expect(buildAlbedoMipLevels(new Uint8Array(7).fill(99), 8, 4)).toEqual(
      buildAlbedoMipLevelsTs(new Uint8Array(7).fill(99), 8, 4),
    );
  });

  it('falls back cleanly to pure-TypeScript helpers when WASM is restricted (workerd/CSP)', () => {
    const great = skyPresetById('great').spec;
    const expectedOv = generateStandInOverviewTs(great, 128, 16);
    setSkyOverviewWasmFallbackForTests(true);
    expect(isSkyOverviewWasmAvailable()).toBe(false);

    const fallbackOv = generateStandInOverview(great, 128, 16);
    assertOverviewExact(fallbackOv, expectedOv, 'fallback-standin');
    expect(prepareOverviewBand(fallbackOv, 32)).toEqual(prepareOverviewBandTs(expectedOv, 32));
    expect(buildAlbedoMipLevels(fallbackOv.albedo, 128, 16)).toEqual(
      buildAlbedoMipLevelsTs(expectedOv.albedo, 128, 16),
    );
  });

  it('bounds linear memory at 512 pages (32 MiB) and fails closed on oversized bands (#5830)', () => {
    const mod = new WebAssembly.Module(getSkyOverviewWasmBytes() as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(512)).toThrow(RangeError);

    expect(
      runDownsampleOverviewBandWasm(
        new Uint8Array(0),
        new Float32Array(0),
        8192,
        4096,
        1024,
        2,
        new Uint8Array(0),
        new Uint16Array(0),
      ),
    ).toBe(false);
  });

  it('meets Rule-9 constant budgets under measureBudget for stand-in, downsample band, and mip pyramid', async () => {
    const great = skyPresetById('great').spec;
    const sampleOv = generateStandInOverview(great, 2048, 64);

    // Real budgets: standIn(2048x64) < 15 ms, prepareBand(f=4) < 1.0 ms, buildMips(2048x64) < 1.0 ms.
    // CI tests allow 10x headroom per Rule 9.
    let sink = 0;
    const standIn = await measureBudget(
      () => {
        const ov = generateStandInOverview(great, 2048, 64);
        sink += ov.albedo[0] ?? 0;
      },
      { rounds: 8, warmups: 3, pauseMs: 0 },
    );
    const bandDown = await measureBudget(
      () => {
        const b = prepareOverviewBand(sampleOv, 512);
        sink += b.heightsF16[0] ?? 0;
      },
      { rounds: 20, warmups: 5, pauseMs: 0 },
    );
    const mipBuild = await measureBudget(
      () => {
        const m = buildAlbedoMipLevels(sampleOv.albedo, 2048, 64);
        sink += m.length;
      },
      { rounds: 20, warmups: 5, pauseMs: 0 },
    );

    expect(sink).toBeGreaterThanOrEqual(0);
    console.log(
      `[sky/wasm] standIn(2048x64)=${standIn.normalisedMs.toFixed(3)}ms norm (raw=${standIn.ms.toFixed(3)}ms, factor=${standIn.runnerFactor.toFixed(2)}x, limit=150ms); ` +
        `band(f=4)=${bandDown.normalisedMs.toFixed(3)}ms norm (limit=10ms); ` +
        `mips(2048x64)=${mipBuild.normalisedMs.toFixed(3)}ms norm (limit=10ms)`,
    );
    expect(standIn.normalisedMs).toBeLessThan(150);
    expect(bandDown.normalisedMs).toBeLessThan(10);
    expect(mipBuild.normalisedMs).toBeLessThan(10);
  });
});

// Structural, 0-ULP parity, fallback, and Rule-9 budget verification for wind-ribbons-kernel.wasm (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createWindRibbonsPackScratch,
  packWindRibbonsInto,
  packWindRibbonsIntoTs,
  WIND_RIBBON_INSTANCE_FLOATS,
  WIND_RIBBONS_MAX_VISIBLE,
  type WindRibbonsPackOptions,
} from '../placement.ts';
import { MAX_SYNC_WASM_BYTES, resolveWat2Wasm } from './build.ts';
import { WIND_RIBBONS_KERNEL_WASM_B64, WIND_RIBBONS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeWindRibbonsWasmB64,
  getWindRibbonsWasmRuntime,
  resetWindRibbonsWasmCacheForTests,
  setForceWindRibbonsWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(wasmDir, 'build.ts');
const wasmFilePath = join(wasmDir, 'wind-ribbons-kernel.wasm');
const watFilePath = join(wasmDir, 'wind-ribbons-kernel.wat');
const indexFilePath = join(wasmDir, 'index.ts');

function makeBandedOneillRing(): RingSpec {
  return {
    ...debugRing(),
    radiusM: 3_200,
    widthM: 32_000,
    circumferenceM: 20_480,
    ends: 'caps',
    bands: 6,
    generator: 'oneill-banded-v1',
  };
}

function makeGreatRing(): RingSpec {
  return {
    ...debugRing(),
    name: 'great-ring-wind-wasm-test',
    seed: 0xfeedfacecafebeefn,
    circumferenceM: 262_144 * 2048,
  };
}

function assertBitExactParity(
  ring: RingSpec,
  cam: RingPos,
  opts: WindRibbonsPackOptions = {},
): number {
  const outWasm = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
  const outTs = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
  const scratchWasm = createWindRibbonsPackScratch();
  const scratchTs = createWindRibbonsPackScratch();

  const cWasm = packWindRibbonsInto(ring, cam, outWasm, scratchWasm, opts);
  const cTs = packWindRibbonsIntoTs(ring, cam, outTs, scratchTs, opts);
  expect(cWasm).toBe(cTs);

  const floatLen = cWasm * WIND_RIBBON_INSTANCE_FLOATS;
  const uWasm = new Uint32Array(outWasm.buffer, outWasm.byteOffset, floatLen);
  const uTs = new Uint32Array(outTs.buffer, outTs.byteOffset, floatLen);
  for (let i = 0; i < floatLen; i++) {
    expect(uWasm[i]).toBe(uTs[i]);
  }
  return cWasm;
}

afterEach(() => {
  setForceWindRibbonsWasmFallback(false);
  resetWindRibbonsWasmCacheForTests();
  vi.unstubAllGlobals();
});

describe('wind-ribbons-kernel WAT/WASM module (#736)', () => {
  it('enforces <= 4,096 B, zero imports, 2-page static memory, atob-free B64_LUT, and build.ts --check', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmFilePath));
    expect(fileBytes.byteLength).toBe(WIND_RIBBONS_KERNEL_WASM_BYTES);
    expect(fileBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const decoded = decodeWindRibbonsWasmB64(WIND_RIBBONS_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(fileBytes.byteLength);
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(fileBytes))).toBe(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('mem');
    expect(exports).toContain('collectWindCandidates');
    expect(exports).toContain('packWindCandidates');

    const watSrc = readFileSync(watFilePath, 'utf8');
    const watNoComments = watSrc.replace(/;;.*$/gm, '');
    expect(watNoComments).toContain('(memory (export "mem") 2 2)');
    expect(watNoComments).not.toContain('memory.grow');

    const idxSrc = readFileSync(indexFilePath, 'utf8');
    const idxNoComments = idxSrc.replace(/\/\/.*$/gm, '');
    expect(idxNoComments).not.toMatch(/\batob\s*\(/);
    expect(idxNoComments).not.toContain('Buffer.');
    expect(idxNoComments).toContain('B64_LUT');

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [buildScriptPath, '--check'], { stdio: 'pipe' });
    }
  });

  it('matches packWindRibbonsIntoTs bit-for-bit (0-ULP Uint32Array) across Open Ring, Option B O’Neill, Great Ring, slopes, and seam wraps', () => {
    expect(getWindRibbonsWasmRuntime()).not.toBeNull();

    const ring = debugRing();
    const banded = makeBandedOneillRing();
    const great = makeGreatRing();

    expect(
      assertBitExactParity(ring, { ts0: 10, s: 20, u: 0, h: 65 }, { windS: 10, windU: 0 }),
    ).toBeGreaterThan(8);

    // Upslope ridge lift vs calm flats + custom synthetic ground.
    expect(
      assertBitExactParity(
        ring,
        { ts0: 10, s: 20, u: 0, h: 65 },
        {
          windS: 10,
          windU: 0,
          groundSampler: (_r, ts0, s) => 10 + floorMod(ts0 * TILE_BASE_M + s, 2000) * 0.45,
        },
      ),
    ).toBeGreaterThan(8);

    // Seam wrap at s = 0 / C.
    expect(
      assertBitExactParity(ring, { ts0: 0, s: 4, u: 0, h: 55 }, { groundSampler: () => 18 }),
    ).toBeGreaterThan(8);

    // O'Neill Option B banded cylinder (land vs window center).
    const cBand = assertBitExactParity(
      banded,
      { ts0: 10, s: 0, u: 0, h: 80 },
      { maxDistM: 900, groundSampler: () => 20 },
    );
    expect(cBand).toBeGreaterThan(0);
    expect(
      assertBitExactParity(
        banded,
        { ts0: 80, s: 0, u: 0, h: 80 },
        { maxDistM: 1_200, groundSampler: () => 20 },
      ),
    ).toBe(0);

    // Great Ring + high-altitude flight AGL band.
    assertBitExactParity(
      great,
      { ts0: 250_000_000, s: 12.5, u: -180, h: 320 },
      { maxDistM: 2_800, windS: 12, windU: -7 },
    );

    // Non-finite ground samples + airless skip gate.
    expect(
      assertBitExactParity(
        ring,
        { ts0: 2, s: 10, u: 0, h: 55 },
        { groundSampler: () => Number.NaN },
      ),
    ).toBe(0);
    expect(
      assertBitExactParity(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        { ts0: 2, s: 10, u: 0, h: 55 },
      ),
    ).toBe(0);
  });

  it('falls back transparently when WebAssembly is unavailable or output/scratch sizes bypass kernel capacity', () => {
    const ring = debugRing();
    const cam: RingPos = { ts0: 10, s: 12, u: 0, h: 65 };
    const outNoWasm = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
    const outTs = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
    const sNoWasm = createWindRibbonsPackScratch();
    const sTs = createWindRibbonsPackScratch();

    vi.stubGlobal('WebAssembly', undefined);
    resetWindRibbonsWasmCacheForTests();
    expect(getWindRibbonsWasmRuntime()).toBeNull();
    const cNoWasm = packWindRibbonsInto(ring, cam, outNoWasm, sNoWasm, {
      groundSampler: () => 22,
    });
    const cTs = packWindRibbonsIntoTs(ring, cam, outTs, sTs, { groundSampler: () => 22 });
    expect(cNoWasm).toBe(cTs);
    expect(cNoWasm).toBeGreaterThan(8);
    expect(Array.from(outNoWasm)).toEqual(Array.from(outTs));

    // Tiny output buffer & oversized candidate count route safely.
    vi.unstubAllGlobals();
    resetWindRibbonsWasmCacheForTests();
    const tinyOut = new Float32Array(4 * WIND_RIBBON_INSTANCE_FLOATS);
    const tinyOutTs = new Float32Array(4 * WIND_RIBBON_INSTANCE_FLOATS);
    expect(packWindRibbonsInto(ring, cam, tinyOut, sNoWasm, { groundSampler: () => 22 })).toBe(
      packWindRibbonsIntoTs(ring, cam, tinyOutTs, sTs, { groundSampler: () => 22 }),
    );
    expect(Array.from(tinyOut)).toEqual(Array.from(tinyOutTs));
  });

  it('meets Rule-9 10x CPU pack budget via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const outWasm = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
    const outTs = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
    const scratchWasm = createWindRibbonsPackScratch();
    const scratchTs = createWindRibbonsPackScratch();
    const cam: RingPos = { ts0: 10, s: 12, u: 0, h: 65 };
    const iters = 20;

    const wasmBench = await measureBudget(() => {
      for (let i = 0; i < iters; i++) {
        packWindRibbonsInto(ring, cam, outWasm, scratchWasm);
      }
    });

    setForceWindRibbonsWasmFallback(true);
    const tsBench = await measureBudget(() => {
      for (let i = 0; i < iters; i++) {
        packWindRibbonsInto(ring, cam, outTs, scratchTs);
      }
    });
    setForceWindRibbonsWasmFallback(false);

    const perFrameMs = wasmBench.normalisedMs / iters;
    console.log(
      `[wind-ribbons-wasm] wasm=${(wasmBench.ms / iters).toFixed(4)} ms (norm=${perFrameMs.toFixed(4)} ms, factor=${wasmBench.runnerFactor.toFixed(2)}) vs ts=${(tsBench.ms / iters).toFixed(4)} ms`,
    );
    // Real target < 0.25 ms; Rule-9 10x CI threshold = 2.5 ms.
    expect(perFrameMs).toBeLessThan(2.5);
  });
});

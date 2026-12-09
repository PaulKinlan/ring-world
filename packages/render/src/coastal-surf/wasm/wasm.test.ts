// Structural, 0-ULP parity, fallback, and Rule-9 budget verification for coastal-surf-kernel.wasm (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  COASTAL_SURF_INSTANCE_FLOATS,
  COASTAL_SURF_UNIFORM_FLOATS,
  type CoastalHeightSampler,
  type CoastalSurfSkipReason,
  type CoastalSurfViewInput,
  createCoastalSurfScratch,
  packCoastalSurfInto,
  packCoastalSurfIntoTs,
} from '../placement.ts';
import { MAX_SYNC_WASM_BYTES, resolveWat2Wasm } from './build.ts';
import { COASTAL_SURF_KERNEL_WASM_B64, COASTAL_SURF_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeCoastalSurfWasmB64,
  getCoastalSurfWasmRuntime,
  resetCoastalSurfWasmCacheForTests,
  setForceCoastalSurfWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const buildScriptPath = join(wasmDir, 'build.ts');
const wasmFilePath = join(wasmDir, 'coastal-surf-kernel.wasm');
const watFilePath = join(wasmDir, 'coastal-surf-kernel.wat');
const indexFilePath = join(wasmDir, 'index.ts');

const gentleBeach: CoastalHeightSampler = (_r, _ts0, _s, u) => u * 0.08;
const steepFjord: CoastalHeightSampler = (_r, _ts0, _s, u) => u * 0.42;

function makeResultSlot() {
  return {
    skip: false,
    reason: 'ok' as CoastalSurfSkipReason,
    instanceCount: 0,
    anchorCount: 0,
    cacheHit: false,
  };
}

function assertBitExactParity(
  ring: Readonly<RingSpec> | null,
  view: Readonly<CoastalSurfViewInput> | null,
  timeS: number,
  reducedMotion: boolean,
  sampler: CoastalHeightSampler | undefined,
): number {
  const sWasm = createCoastalSurfScratch();
  const sTs = createCoastalSurfScratch();
  const rWasm = makeResultSlot();
  const rTs = makeResultSlot();

  packCoastalSurfInto(ring, view, timeS, reducedMotion, sampler, null, sWasm, rWasm);
  packCoastalSurfIntoTs(ring, view, timeS, reducedMotion, sampler, null, sTs, rTs);

  expect(rWasm).toEqual(rTs);
  if (rWasm.skip || rWasm.instanceCount <= 0) return rWasm.instanceCount;

  const uWasm = new Uint32Array(
    sWasm.uniforms.buffer,
    sWasm.uniforms.byteOffset,
    COASTAL_SURF_UNIFORM_FLOATS,
  );
  const uTs = new Uint32Array(
    sTs.uniforms.buffer,
    sTs.uniforms.byteOffset,
    COASTAL_SURF_UNIFORM_FLOATS,
  );
  for (let i = 0; i < COASTAL_SURF_UNIFORM_FLOATS; i++) {
    expect(uWasm[i]).toBe(uTs[i]);
  }

  const instFloats = rWasm.instanceCount * COASTAL_SURF_INSTANCE_FLOATS;
  const iWasm = new Uint32Array(sWasm.instances.buffer, sWasm.instances.byteOffset, instFloats);
  const iTs = new Uint32Array(sTs.instances.buffer, sTs.instances.byteOffset, instFloats);
  for (let i = 0; i < instFloats; i++) {
    expect(iWasm[i]).toBe(iTs[i]);
  }
  return rWasm.instanceCount;
}

afterEach(() => {
  setForceCoastalSurfWasmFallback(false);
  resetCoastalSurfWasmCacheForTests();
  vi.unstubAllGlobals();
});

describe('coastal-surf-kernel WAT/WASM module (#736)', () => {
  it('enforces <= 4,096 B, zero imports, 2-page static memory, atob-free B64_LUT, and build.ts --check', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmFilePath));
    expect(fileBytes.byteLength).toBe(COASTAL_SURF_KERNEL_WASM_BYTES);
    expect(fileBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const decoded = decodeCoastalSurfWasmB64(COASTAL_SURF_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(fileBytes.byteLength);
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(fileBytes))).toBe(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('mem');
    expect(exports).toContain('collectCoastalCells');
    expect(exports).toContain('buildCoastalAnchorCache');
    expect(exports).toContain('packCoastalSurfFrame');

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

  it('matches packCoastalSurfIntoTs bit-for-bit (0-ULP Uint32Array) across beaches, fjords, seams, Option B O’Neill, live coastlines, and multi-scratch switches', () => {
    expect(getCoastalSurfWasmRuntime()).not.toBeNull();

    const ring = debugRing();
    const C = ring.circumferenceM;

    // Gentle beach + seam wrap + reducedMotion + negative timeS.
    expect(
      assertBitExactParity(
        ring,
        { ts0: 0, s: C - 10, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
        -5.5,
        true,
        gentleBeach,
      ),
    ).toBeGreaterThan(6);

    // Steep fjord shoreline.
    expect(
      assertBitExactParity(
        ring,
        { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
        10,
        false,
        steepFjord,
      ),
    ).toBeGreaterThan(6);

    // Default syntheticHeightRaw coastline.
    const shoreS = 37_376;
    const shoreTs0 = Math.floor(shoreS / TILE_BASE_M);
    expect(
      assertBitExactParity(
        ring,
        {
          ts0: shoreTs0,
          s: shoreS - shoreTs0 * TILE_BASE_M,
          u: -12_288,
          h: 45,
          yaw: 0,
          pitch: -0.2,
          fovRad: 1.15,
        },
        12,
        false,
        undefined,
      ),
    ).toBeGreaterThan(0);

    // Option B banded O'Neill cylinder (land strip vs window strip).
    const banded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
    };
    const landCenterS = banded.circumferenceM * (1 / 12);
    expect(
      assertBitExactParity(
        banded,
        {
          ts0: Math.floor(landCenterS / TILE_BASE_M),
          s: landCenterS % TILE_BASE_M,
          u: 0,
          h: 40,
          yaw: 0,
          pitch: -0.2,
          fovRad: 1.15,
        },
        10,
        false,
        gentleBeach,
      ),
    ).toBeGreaterThan(4);
    const windowCenterS = banded.circumferenceM * 0.25;
    expect(
      assertBitExactParity(
        banded,
        {
          ts0: Math.floor(windowCenterS / TILE_BASE_M),
          s: windowCenterS % TILE_BASE_M,
          u: 0,
          h: 40,
          yaw: 0,
          pitch: -0.2,
          fovRad: 1.15,
        },
        10,
        false,
        gentleBeach,
      ),
    ).toBe(0);

    // Fast-skips & NaN cardinal protection.
    expect(
      assertBitExactParity(
        ring,
        { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 },
        10,
        false,
        (_r, _ts0, _s, u) => (Math.abs(u) > 20 ? Number.NaN : 6),
      ),
    ).toBe(0);

    // Multi-scratch cache alternation keeps ANCHOR_CACHE_BUF isolated across scratches.
    const sA = createCoastalSurfScratch();
    const sB = createCoastalSurfScratch();
    const rA = makeResultSlot();
    const rB = makeResultSlot();
    const viewA = { ts0: 0, s: 20, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 };
    const viewB = { ts0: 50, s: 10, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 };

    packCoastalSurfInto(ring, viewA, 15, false, gentleBeach, null, sA, rA);
    packCoastalSurfInto(ring, viewB, 15, false, steepFjord, null, sB, rB);

    const snapA = new Uint32Array(sA.instances.slice(0, rA.instanceCount * 12).buffer);
    packCoastalSurfInto(ring, viewA, 15, false, gentleBeach, null, sA, rA);
    expect(rA.cacheHit).toBe(true);
    expect(new Uint32Array(sA.instances.slice(0, rA.instanceCount * 12).buffer)).toEqual(snapA);
  });

  it('falls back transparently when WebAssembly is unavailable', () => {
    const ring = debugRing();
    const view = { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: -0.2, fovRad: 1.15 };

    vi.stubGlobal('WebAssembly', undefined);
    resetCoastalSurfWasmCacheForTests();
    expect(getCoastalSurfWasmRuntime()).toBeNull();

    const sNoWasm = createCoastalSurfScratch();
    const sTs = createCoastalSurfScratch();
    const rNoWasm = makeResultSlot();
    const rTs = makeResultSlot();

    packCoastalSurfInto(ring, view, 12, false, gentleBeach, null, sNoWasm, rNoWasm);
    packCoastalSurfIntoTs(ring, view, 12, false, gentleBeach, null, sTs, rTs);

    expect(rNoWasm).toEqual(rTs);
    expect(rNoWasm.instanceCount).toBeGreaterThan(0);
    expect(Array.from(sNoWasm.uniforms)).toEqual(Array.from(sTs.uniforms));
    expect(Array.from(sNoWasm.instances)).toEqual(Array.from(sTs.instances));
  });

  it('meets Rule-9 10x CPU pack budget on both warm cache-hit and cold cache-rebuild paths', async () => {
    const ring = debugRing();
    const shoreS = 37_376;
    const shoreTs0 = Math.floor(shoreS / TILE_BASE_M);
    const view = {
      ts0: shoreTs0,
      s: shoreS - shoreTs0 * TILE_BASE_M,
      u: -12_288,
      h: 45,
      yaw: 0,
      pitch: -0.2,
      fovRad: 1.15,
    };
    const scratchWasm = createCoastalSurfScratch();
    const scratchTs = createCoastalSurfScratch();
    const res = makeResultSlot();

    packCoastalSurfInto(ring, view, 12, false, undefined, null, scratchWasm, res);
    const warmWasm = await measureBudget(() => {
      packCoastalSurfInto(ring, view, 12.5, false, undefined, null, scratchWasm, res);
    });

    setForceCoastalSurfWasmFallback(true);
    packCoastalSurfInto(ring, view, 12, false, undefined, null, scratchTs, res);
    const warmTs = await measureBudget(() => {
      packCoastalSurfInto(ring, view, 12.5, false, undefined, null, scratchTs, res);
    });
    setForceCoastalSurfWasmFallback(false);

    const coldWasm = await measureBudget(() => {
      scratchWasm.cacheValid = false;
      packCoastalSurfInto(ring, view, 12, false, undefined, null, scratchWasm, res);
    });

    console.log(
      `[coastal-surf-wasm] warm=${warmWasm.ms.toFixed(4)} ms (norm=${warmWasm.normalisedMs.toFixed(4)} ms) vs ts=${warmTs.ms.toFixed(4)} ms; cold=${coldWasm.ms.toFixed(4)} ms (norm=${coldWasm.normalisedMs.toFixed(4)} ms, factor=${warmWasm.runnerFactor.toFixed(2)})`,
    );
    expect(warmWasm.normalisedMs).toBeLessThan(2.5);
    expect(coldWasm.normalisedMs).toBeLessThan(5.0);
  });
});

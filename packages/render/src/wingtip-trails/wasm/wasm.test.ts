// Differential 0-ULP parity, pure-TS fallback, and Rule-9 measureBudget verification
// for `wingtip-trails-kernel.wasm` (#736, #2794).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyViewState, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  type PackWingtipTrailsOptions,
  packWingtipTrailsInto,
  packWingtipTrailsIntoTs,
  WINGTIP_TRAILS_INSTANCE_FLOATS,
  WINGTIP_TRAILS_MAX_CONTRAILS,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { WINGTIP_TRAILS_KERNEL_WASM_B64, WINGTIP_TRAILS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeWingtipTrailsWasmBase64,
  getWingtipTrailsWasmBytes,
  getWingtipTrailsWasmRuntime,
  resetWingtipTrailsWasmCacheForTests,
  setForceWingtipTrailsWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectInstancesBitExact(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  opts: PackWingtipTrailsOptions,
  label: string,
): number {
  const bufLen = WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS;
  const wasmOut = new Float32Array(bufLen);
  const tsOut = new Float32Array(bufLen);
  const wCount = packWingtipTrailsInto(ring, view, animTimeS, wasmOut, opts);
  const tCount = packWingtipTrailsIntoTs(ring, view, animTimeS, tsOut, opts);
  expect(wCount, `${label} count`).toBe(tCount);

  const floatCount = wCount * WINGTIP_TRAILS_INSTANCE_FLOATS;
  const wBits = new Uint32Array(wasmOut.buffer, wasmOut.byteOffset, floatCount);
  const tBits = new Uint32Array(tsOut.buffer, tsOut.byteOffset, floatCount);
  for (let i = 0; i < floatCount; i++) {
    expect(wBits[i], `${label} float[${i}]`).toBe(tBits[i]);
  }
  return wCount;
}

describe('wingtip-trails-kernel WAT/WASM module (#736, #2794)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setForceWingtipTrailsWasmFallback(false);
    resetWingtipTrailsWasmCacheForTests();
  });

  it('is <= 4,096 B, zero-import, static 1-page memory, atob-free decoded, and passes --check', () => {
    const bytes = getWingtipTrailsWasmBytes();
    const diskBytes = readFileSync(join(wasmDir, 'wingtip-trails-kernel.wasm'));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBe(WINGTIP_TRAILS_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(Buffer.compare(bytes, diskBytes)).toBe(0);
    expect(Buffer.compare(Buffer.from(WINGTIP_TRAILS_KERNEL_WASM_B64, 'base64'), diskBytes)).toBe(
      0,
    );

    vi.stubGlobal('atob', undefined);
    expect(
      Buffer.compare(decodeWingtipTrailsWasmBase64(WINGTIP_TRAILS_KERNEL_WASM_B64), diskBytes),
    ).toBe(0);

    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('packWingtipTrails');

    const rt = getWingtipTrailsWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65536);

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const ring = { ...debugRing(), seed: 535311n };
    const view = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 150, u: 0, h: 900 };
    const baseline = new Float32Array(
      WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS,
    );
    const nWasm = packWingtipTrailsInto(ring, view, 12.5, baseline);
    expect(nWasm).toBeGreaterThan(4);

    resetWingtipTrailsWasmCacheForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getWingtipTrailsWasmRuntime()).toBeNull();

    const fallback = new Float32Array(
      WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS,
    );
    const nFb = packWingtipTrailsInto(ring, view, 12.5, fallback);
    expect(nFb).toBe(nWasm);
    const wBits = new Uint32Array(
      baseline.buffer,
      baseline.byteOffset,
      nWasm * WINGTIP_TRAILS_INSTANCE_FLOATS,
    );
    const fBits = new Uint32Array(
      fallback.buffer,
      fallback.byteOffset,
      nFb * WINGTIP_TRAILS_INSTANCE_FLOATS,
    );
    for (let i = 0; i < wBits.length; i++) {
      expect(fBits[i]).toBe(wBits[i]);
    }
  });

  it('matches pure-TS 0-ULP bit-for-bit across open rings, Great Ringworld seams, O’Neill bands, and edge cases', () => {
    const openRing = { ...debugRing(), seed: 535311n };
    for (const s of [
      0,
      -0,
      -150,
      openRing.circumferenceM - 150,
      openRing.circumferenceM + 42,
      1000,
    ]) {
      for (const timeS of [0, 12.5, 1e6]) {
        expectInstancesBitExact(
          openRing,
          { ...emptyViewState(), ts0: 0, s, u: 0, h: 1200 },
          timeS,
          { spawnChance: 0.9 },
          `open-s=${s}-t=${timeS}`,
        );
      }
    }

    const greatRing = ringSpecFromName('great-wingtip', presets.great).spec;
    for (const s of [0, greatRing.circumferenceM - 250, -500, greatRing.circumferenceM * 0.5]) {
      const nGreat = expectInstancesBitExact(
        greatRing,
        { ...emptyViewState(), ts0: 0, s, u: -400, h: 1500 },
        18,
        { spawnChance: 0.9 },
        `great-s=${s}`,
      );
      expect(nGreat).toBeGreaterThan(0);
    }

    const cylBase: RingSpec = {
      ...debugRing(),
      seed: 953204n,
      ends: 'caps',
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    for (const bands of [0, 3, 4, 6]) {
      const cyl: RingSpec = { ...cylBase, bands };
      for (let k = 0; k < 6; k++) {
        const s = (k / 6) * cyl.circumferenceM;
        expectInstancesBitExact(
          cyl,
          { ...emptyViewState(), ts0: 0, s, u: 500, h: 300 },
          18,
          { spawnChance: 0.9 },
          `cyl-b${bands}-k${k}`,
        );
      }
    }

    // Edge cases: NaN, -0, zero circ, airless, wrecked, short out buffer
    const shortOut = new Float32Array(8);
    expect(
      packWingtipTrailsInto(openRing, { ...emptyViewState(), ts0: 0, s: 0, u: 0 }, 0, shortOut),
    ).toBe(0);
    expect(
      expectInstancesBitExact(
        openRing,
        { ...emptyViewState(), ts0: 0, s: Number.NaN, u: Number.NaN, h: 900 },
        Number.NaN,
        {},
        'nan-view',
      ),
    ).toBe(0);
    expect(
      expectInstancesBitExact(
        { ...openRing, circumferenceM: 0 },
        emptyViewState(),
        10,
        {},
        'zero-circ',
      ),
    ).toBe(0);
    expect(
      expectInstancesBitExact(
        { ...openRing, atmosphere: { ...openRing.atmosphere, density: 0 } },
        emptyViewState(),
        10,
        {},
        'vacuum',
      ),
    ).toBe(0);
  });

  it('meets Rule-9 10x CPU pack budget via @arcward/perfkit measureBudget', async () => {
    const ring = { ...debugRing(), seed: 535311n };
    const view = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 150, u: 0, h: 900 };
    const outW = new Float32Array(WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS);
    const outT = new Float32Array(WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS);

    const wasmBench = await measureBudget(
      () => packWingtipTrailsInto(ring, view, 12.5, outW, { spawnChance: 0.9 }),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    const tsBench = await measureBudget(
      () => packWingtipTrailsIntoTs(ring, view, 12.5, outT, { spawnChance: 0.9 }),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );

    console.log(
      `[wingtip-trails-wasm] wasm=${wasmBench.ms.toFixed(4)} ms (norm=${wasmBench.normalisedMs.toFixed(4)} ms, factor=${wasmBench.runnerFactor.toFixed(2)}) vs ts=${tsBench.ms.toFixed(4)} ms`,
    );

    // Real budget < 0.15 ms (Rule-9 10x CI cap = 1.5 ms).
    expect(wasmBench.normalisedMs).toBeLessThan(1.5);
  });
});

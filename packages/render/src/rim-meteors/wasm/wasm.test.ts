// Differential 0-ULP parity, pure-TS fallback, and Rule-9 measureBudget verification
// for `rim-meteors-kernel.wasm` (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createRimMeteorsPackScratch,
  packRimMeteorsInto,
  packRimMeteorsIntoTs,
  RIM_METEOR_FROZEN_TIME_S,
  RIM_METEOR_INSTANCE_FLOATS,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { RIM_METEORS_KERNEL_WASM_B64, RIM_METEORS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeRimMeteorsWasmBase64,
  getRimMeteorsWasmBytes,
  getRimMeteorsWasmRuntime,
  RIM_METEORS_WASM_MAX_ACTIVE,
  resetRimMeteorsWasmCacheForTests,
  setForceRimMeteorsWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectMeteorsBitExact(
  ring: RingSpec,
  timeS: number,
  skyGain: number,
  label: string,
  maxActive = 32,
): number {
  const sW = createRimMeteorsPackScratch(maxActive);
  const sT = createRimMeteorsPackScratch(maxActive);
  const wCount = packRimMeteorsInto(ring, timeS, skyGain, sW);
  const tCount = packRimMeteorsIntoTs(ring, timeS, skyGain, sT);
  expect(wCount, `${label} count`).toBe(tCount);
  const floatCount = wCount * RIM_METEOR_INSTANCE_FLOATS;
  const wBits = new Uint32Array(sW.instances.buffer, sW.instances.byteOffset, floatCount);
  const tBits = new Uint32Array(sT.instances.buffer, sT.instances.byteOffset, floatCount);
  for (let i = 0; i < floatCount; i++) {
    expect(wBits[i], `${label} float[${i}]`).toBe(tBits[i]);
  }
  return wCount;
}

describe('rim-meteors-kernel WAT/WASM module (#736)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setForceRimMeteorsWasmFallback(false);
    resetRimMeteorsWasmCacheForTests();
  });

  it('is <= 4,096 B, zero-import, static 1-page memory, atob-free decoded, and passes --check', () => {
    const bytes = getRimMeteorsWasmBytes();
    const diskBytes = readFileSync(join(wasmDir, 'rim-meteors-kernel.wasm'));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBe(RIM_METEORS_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(Buffer.compare(bytes, diskBytes)).toBe(0);
    expect(Buffer.compare(Buffer.from(RIM_METEORS_KERNEL_WASM_B64, 'base64'), diskBytes)).toBe(0);

    vi.stubGlobal('atob', undefined);
    expect(Buffer.compare(decodeRimMeteorsWasmBase64(RIM_METEORS_KERNEL_WASM_B64), diskBytes)).toBe(
      0,
    );

    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('packRimMeteors');

    const rt = getRimMeteorsWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65536);

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or scratch exceeds maxActive', () => {
    const ring = debugRing();
    const sBase = createRimMeteorsPackScratch();
    const nWasm = packRimMeteorsInto(ring, RIM_METEOR_FROZEN_TIME_S, 1.0, sBase);
    expect(nWasm).toBeGreaterThan(2);

    resetRimMeteorsWasmCacheForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getRimMeteorsWasmRuntime()).toBeNull();

    const sFb = createRimMeteorsPackScratch();
    const nFb = packRimMeteorsInto(ring, RIM_METEOR_FROZEN_TIME_S, 1.0, sFb);
    expect(nFb).toBe(nWasm);
    const wBits = new Uint32Array(
      sBase.instances.buffer,
      sBase.instances.byteOffset,
      nWasm * RIM_METEOR_INSTANCE_FLOATS,
    );
    const fBits = new Uint32Array(
      sFb.instances.buffer,
      sFb.instances.byteOffset,
      nFb * RIM_METEOR_INSTANCE_FLOATS,
    );
    for (let i = 0; i < wBits.length; i++) {
      expect(fBits[i]).toBe(wBits[i]);
    }

    vi.unstubAllGlobals();
    resetRimMeteorsWasmCacheForTests();
    const nBig = expectMeteorsBitExact(
      ring,
      18.5,
      1.0,
      'oversized-maxActive',
      RIM_METEORS_WASM_MAX_ACTIVE + 16,
    );
    expect(nBig).toBeGreaterThan(2);
  });

  it('matches pure-TS 0-ULP bit-for-bit across seeds, times, gains, caps, and edge cases', () => {
    const base = debugRing();
    for (const seed of [base.seed, 0n, 1n, -0x123456789abcdef0n, 0xfeedfacecafebeefn]) {
      const ring: RingSpec = { ...base, seed };
      for (const timeS of [0, -0, RIM_METEOR_FROZEN_TIME_S, 18.5, 432.75, 86_400]) {
        for (const skyGain of [1.0, 0.45, 0.08]) {
          expectMeteorsBitExact(ring, timeS, skyGain, `seed=${seed}-t=${timeS}-g=${skyGain}`);
        }
      }
    }

    // Tight capacity limit (3 slots) & edge cases
    expect(expectMeteorsBitExact(base, 18.5, 1.0, 'cap-3', 3)).toBeLessThanOrEqual(3);
    expect(expectMeteorsBitExact(base, Number.NaN, 1.0, 'nan-time')).toBeGreaterThanOrEqual(0);
    expect(expectMeteorsBitExact(base, 18.5, Number.NaN, 'nan-gain')).toBe(0);
    expect(expectMeteorsBitExact(base, 18.5, 0.01, 'tiny-gain')).toBe(0);
    expect(expectMeteorsBitExact(base, -50, 1.0, 'neg-time')).toBeGreaterThanOrEqual(0);
  });

  it('meets Rule-9 10x CPU pack budget via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const sW = createRimMeteorsPackScratch();
    const sT = createRimMeteorsPackScratch();

    const wasmBench = await measureBudget(() => packRimMeteorsInto(ring, 18.5, 1.0, sW));
    const tsBench = await measureBudget(() => packRimMeteorsIntoTs(ring, 18.5, 1.0, sT));

    console.log(
      `[rim-meteors-wasm] wasm=${wasmBench.ms.toFixed(4)} ms (norm=${wasmBench.normalisedMs.toFixed(4)} ms, factor=${wasmBench.runnerFactor.toFixed(2)}) vs ts=${tsBench.ms.toFixed(4)} ms`,
    );

    // Real budget < 0.05 ms -> Rule-9 10x CI threshold = 0.5 ms.
    expect(wasmBench.normalisedMs).toBeLessThan(0.5);
  });
});

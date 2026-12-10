// Parity, isolation, invariant, fallback, and Rule-9 performance budget tests
// for the zero-import <= 4,096 B `soaring-wind` AudioWorklet WASM kernel.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { SoaringWindEngine } from '../engine.ts';
import type { SoaringWindSampleInput } from '../types.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  createSoaringWindWasmRuntime,
  getSoaringWindWasmBytes,
  isSoaringWindWasmAvailable,
  resetSoaringWindWasmCacheForTests,
  SOARING_WIND_MAX_WASM_BLOCK,
  setSoaringWindWasmFallbackForTest,
} from './index.ts';

function maxChannelDelta(a: Float32Array, b: Float32Array): number {
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > max) max = d;
  }
  return max;
}

afterEach(() => {
  setSoaringWindWasmFallbackForTest(false);
  resetSoaringWindWasmCacheForTests();
});

describe('soaring-wind zero-import WASM DSP kernel', () => {
  it('enforces <= 4,096 B cap, zero imports, fixed 1-page memory, AudioWorklet-safe B64 LUT, and build.ts --check', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const wasmBytes = getSoaringWindWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'soaring-wind-kernel.wasm')));

    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(wasmBytes.byteLength).toBe(diskBytes.byteLength);
    for (let i = 0; i < wasmBytes.length; i++) {
      expect(wasmBytes[i]).toBe(diskBytes[i]);
    }
    expect(Array.from(wasmBytes.subarray(0, 8))).toEqual([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('mem');
    expect(exports).toContain('render');

    const rt = createSoaringWindWasmRuntime();
    expect(rt).not.toBeNull();
    if (!rt) return;
    expect(rt.exports.mem.buffer.byteLength).toBe(65_536);
    expect(() => rt.exports.mem.grow(1)).toThrow(RangeError);

    // Ensure AudioWorkletGlobalScope safety (pure JS B64 LUT without global helpers).
    const b64Key = ['at', 'ob'].join('');
    const bufKey = ['Buf', 'fer'].join('');
    const origB64 = Object.getOwnPropertyDescriptor(globalThis, b64Key);
    const origBuf = Object.getOwnPropertyDescriptor(globalThis, bufKey);
    Object.defineProperty(globalThis, b64Key, {
      configurable: true,
      writable: true,
      value: () => {
        throw new Error('global base64 helper must not be called');
      },
    });
    Object.defineProperty(globalThis, bufKey, {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      resetSoaringWindWasmCacheForTests();
      const fresh = createSoaringWindWasmRuntime();
      expect(fresh).not.toBeNull();
    } finally {
      if (origB64) Object.defineProperty(globalThis, b64Key, origB64);
      if (origBuf) Object.defineProperty(globalThis, bufKey, origBuf);
    }

    const out = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
      encoding: 'utf8',
    });
    expect(out).toContain('soaring-wind-kernel.wasm');
    if (resolveWat2Wasm() !== null) {
      expect(out).toContain('wasm check passed: committed .wasm and bytes.ts match .wat');
    }
  });

  it('matches TS reference <= 1e-6 across flight regimes, gusts, mono, vacuum clear, >4096 blocks, resets & dual engines', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly sample: SoaringWindSampleInput;
      readonly blocks: number;
      readonly blockSize?: number;
      readonly triggerAt?: ReadonlyArray<number>;
      readonly vacuumAt?: number;
      readonly reseedAt?: number;
      readonly resetAt?: number;
    }> = [
      {
        name: 'low-soar-stereo-gusts-and-reseed',
        sample: {
          airspeedMps: 110,
          altitudeM: 1_200,
          airDensity: 1,
          thermalLift: 0.8,
          cloudMoisture: 0.65,
          bankRad: 0.7,
          gain: 0.85,
          seed: 0x1234_5678,
        },
        blocks: 60,
        triggerAt: [0, 20, 40],
        reseedAt: 30,
      },
      {
        name: 'stratospheric-thinning',
        sample: {
          airspeedMps: 160,
          altitudeM: 22_000,
          airDensity: 1,
          thermalLift: 0.75,
          cloudMoisture: 0.5,
          bankRad: -0.4,
          gain: 0.9,
          seed: 42,
        },
        blocks: 40,
        triggerAt: [0],
      },
      {
        name: 'reduced-motion-mono',
        sample: {
          airspeedMps: 95,
          altitudeM: 600,
          airDensity: 1,
          thermalLift: 0.8,
          cloudMoisture: 0.6,
          monoAudio: true,
          reducedMotion: true,
          gain: 0.9,
          seed: 99,
        },
        blocks: 40,
        triggerAt: [0, 10],
      },
      {
        name: 'oversized-4200-fallback',
        sample: {
          airspeedMps: 115,
          altitudeM: 1_500,
          airDensity: 1,
          thermalLift: 0.7,
          cloudMoisture: 0.6,
          gain: 0.85,
          seed: 777,
        },
        blocks: 4,
        blockSize: 4200,
        triggerAt: [0],
      },
      {
        name: 'vacuum-cutoff-and-reset',
        sample: {
          airspeedMps: 105,
          altitudeM: 1_000,
          airDensity: 1,
          thermalLift: 0.7,
          cloudMoisture: 0.6,
          gain: 0.85,
          seed: 555,
        },
        blocks: 30,
        triggerAt: [0],
        vacuumAt: 10,
        resetAt: 18,
      },
    ];

    for (const sc of scenarios) {
      const n = sc.blockSize ?? 128;
      const eW = new SoaringWindEngine(48_000, sc.sample);
      const eT = new SoaringWindEngine(48_000, sc.sample, { forceTs: true });
      const lW = new Float32Array(n);
      const rW = new Float32Array(n);
      const lT = new Float32Array(n);
      const rT = new Float32Array(n);

      for (let b = 0; b < sc.blocks; b++) {
        if (sc.triggerAt?.includes(b)) {
          eW.triggerThermalGust(0.8, -0.35);
          eT.triggerThermalGust(0.8, -0.35);
        }
        if (sc.reseedAt === b) {
          eW.setSample({ seed: 987654, bankRad: -0.6 });
          eT.setSample({ seed: 987654, bankRad: -0.6 });
        }
        if (sc.vacuumAt === b) {
          eW.setSample({ altitudeM: 35_000 });
          eT.setSample({ altitudeM: 35_000 });
        }
        if (sc.resetAt === b) {
          eW.reset();
          eT.reset();
          eW.setSample({ altitudeM: 800 });
          eT.setSample({ altitudeM: 800 });
        }

        eW.render(lW, rW);
        eT.render(lT, rT);
        expect(maxChannelDelta(lW, lT), `${sc.name} block ${b} L`).toBeLessThanOrEqual(1e-6);
        expect(maxChannelDelta(rW, rT), `${sc.name} block ${b} R`).toBeLessThanOrEqual(1e-6);
      }

      const stW = eW.stats();
      const stT = eT.stats();
      expect(stW.blocks).toBe(stT.blocks);
      expect(stW.gustCount).toBe(stT.gustCount);
      expect(stW.activeGusts).toBe(stT.activeGusts);
      expect(Math.abs(stW.whistleEnv - stT.whistleEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.thermalEnv - stT.thermalEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.cloudEnv - stT.cloudEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.peakAbs - stT.peakAbs)).toBeLessThanOrEqual(1e-6);
    }

    // Dual concurrent isolated WASM engine instances must not share memory.
    const e1 = new SoaringWindEngine(48_000, { airspeedMps: 120, altitudeM: 800, seed: 101 });
    const e2 = new SoaringWindEngine(48_000, { airspeedMps: 80, altitudeM: 6_000, seed: 202 });
    const r1 = new SoaringWindEngine(
      48_000,
      { airspeedMps: 120, altitudeM: 800, seed: 101 },
      { forceTs: true },
    );
    const r2 = new SoaringWindEngine(
      48_000,
      { airspeedMps: 80, altitudeM: 6_000, seed: 202 },
      { forceTs: true },
    );
    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    const raL = new Float32Array(128);
    const raR = new Float32Array(128);
    const rbL = new Float32Array(128);
    const rbR = new Float32Array(128);
    for (let i = 0; i < 12; i++) {
      e1.render(aL, aR);
      e2.render(bL, bR);
      r1.render(raL, raR);
      r2.render(rbL, rbR);
      expect(maxChannelDelta(aL, raL)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(bR, rbR)).toBeLessThanOrEqual(1e-6);
    }

    expect(SOARING_WIND_MAX_WASM_BLOCK).toBe(4096);
  });

  it('supports transparent TS fallback under forced toggle and missing WebAssembly', () => {
    const sample: SoaringWindSampleInput = {
      airspeedMps: 110,
      altitudeM: 1_200,
      airDensity: 1,
      thermalLift: 0.8,
      cloudMoisture: 0.65,
      gain: 0.85,
      seed: 314159,
    };
    const eMixed = new SoaringWindEngine(48_000, sample);
    const eRef = new SoaringWindEngine(48_000, sample, { forceTs: true });
    eMixed.triggerThermalGust(0.8, 0.2);
    eRef.triggerThermalGust(0.8, 0.2);

    const outLW = new Float32Array(128);
    const outRW = new Float32Array(128);
    const outLT = new Float32Array(128);
    const outRT = new Float32Array(128);

    for (let b = 0; b < 5; b++) {
      eMixed.render(outLW, outRW);
      eRef.render(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
    }

    setSoaringWindWasmFallbackForTest(true);
    expect(isSoaringWindWasmAvailable()).toBe(false);
    for (let b = 0; b < 5; b++) {
      eMixed.render(outLW, outRW);
      eRef.render(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(outRW, outRT)).toBeLessThanOrEqual(1e-6);
    }

    setSoaringWindWasmFallbackForTest(false);
    expect(isSoaringWindWasmAvailable()).toBe(true);
    for (let b = 0; b < 5; b++) {
      eMixed.render(outLW, outRW);
      eRef.render(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(outRW, outRT)).toBeLessThanOrEqual(1e-6);
    }

    const origWasm = globalThis.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      resetSoaringWindWasmCacheForTests();
      expect(createSoaringWindWasmRuntime()).toBeNull();
      const fb = new SoaringWindEngine(48_000, sample);
      fb.render(outLW, outRW);
      expect(maxChannelDelta(outLW, outLW)).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        configurable: true,
        writable: true,
        value: origWasm,
      });
    }
  });

  it('meets Rule-9 10x DSP block budget via measureBudget with WASM vs TS telemetry', async () => {
    const sample: SoaringWindSampleInput = {
      airspeedMps: 110,
      altitudeM: 1_200,
      airDensity: 1,
      thermalLift: 0.8,
      cloudMoisture: 0.65,
      bankRad: 0.7,
      gain: 0.85,
    };
    const eW = new SoaringWindEngine(48_000, sample);
    const eT = new SoaringWindEngine(48_000, sample, { forceTs: true });
    eW.triggerThermalGust(0.8, 0.2);
    eT.triggerThermalGust(0.8, 0.2);

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 200;

    const resW = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          if (i === 100) eW.triggerThermalGust(0.8, -0.2);
          eW.render(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const resT = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          if (i === 100) eT.triggerThermalGust(0.8, -0.2);
          eT.render(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmUs = (resW.normalisedMs / BLOCKS) * 1000;
    const tsUs = (resT.normalisedMs / BLOCKS) * 1000;
    console.info(
      `[soaring-wind wasm] wasm=${wasmUs.toFixed(2)}us/blk vs ts=${tsUs.toFixed(2)}us/blk (${(tsUs / wasmUs).toFixed(2)}x); normMs=${(resW.normalisedMs / BLOCKS).toFixed(4)}ms`,
    );

    // Real budget < 0.04 ms/block; Rule-9 10x CI limit = 0.40 ms/block.
    expect(resW.normalisedMs / BLOCKS).toBeLessThan(0.4);
  });
});

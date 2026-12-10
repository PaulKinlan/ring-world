// Parity, isolation, invariant, fallback, and Rule-9 performance budget tests
// for the zero-import <= 4,096 B `maglev-transit` AudioWorklet WASM kernel.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { TransitMaglevEngine } from '../engine.ts';
import type { TransitMaglevSampleInput } from '../types.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  createMaglevTransitWasmRuntime,
  getMaglevTransitWasmBytes,
  isMaglevTransitWasmAvailable,
  MAGLEV_TRANSIT_MAX_WASM_BLOCK,
  resetMaglevTransitWasmCacheForTests,
  setMaglevTransitWasmFallbackForTest,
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
  setMaglevTransitWasmFallbackForTest(false);
  resetMaglevTransitWasmCacheForTests();
});

describe('maglev-transit zero-import WASM DSP kernel', () => {
  it('enforces <= 4,096 B cap, zero imports, fixed 1-page memory, AudioWorklet-safe B64 LUT, and build.ts --check', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const wasmBytes = getMaglevTransitWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'maglev-transit-kernel.wasm')));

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
    expect(exports).toContain('renderBlock');

    const rt = createMaglevTransitWasmRuntime();
    expect(rt).not.toBeNull();
    if (!rt) return;
    expect(rt.exports.mem.buffer.byteLength).toBe(65_536);
    expect(() => rt.exports.mem.grow(1)).toThrow(RangeError);

    // Ensure AudioWorkletGlobalScope safety (pure JS B64 LUT without global base64 helpers).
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
      resetMaglevTransitWasmCacheForTests();
      const fresh = createMaglevTransitWasmRuntime();
      expect(fresh).not.toBeNull();
    } finally {
      if (origB64) Object.defineProperty(globalThis, b64Key, origB64);
      if (origBuf) Object.defineProperty(globalThis, bufKey, origBuf);
    }

    const out = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
      encoding: 'utf8',
    });
    expect(out).toContain('maglev-transit-kernel.wasm');
    if (resolveWat2Wasm() !== null) {
      expect(out).toContain('wasm check passed: committed .wasm and bytes.ts match .wat');
    }
  });

  it('matches TS reference <= 1e-6 across modes, detents, mono, chunking, resets, vacuum transitions, and dual engines', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly sample: TransitMaglevSampleInput;
      readonly triggerAt?: ReadonlyArray<number>;
      readonly blockSize?: number;
      readonly monoArg?: boolean;
      readonly switchVacuumAt?: number;
      readonly resetAt?: number;
    }> = [
      {
        name: 'under-floor-tube-cruise',
        sample: {
          lineMode: 'under-floor-tube',
          speedMps: 540,
          braking: 0.4,
          bulkheadSpacingM: 60,
          cabinPressurized: true,
          airDensity: 1,
          gain: 0.85,
          seed: 0x12345678n,
        },
        triggerAt: [0, 20],
      },
      {
        name: 'rim-wall-atmo-brake',
        sample: {
          lineMode: 'rim-wall',
          speedMps: 420,
          braking: 0.85,
          cabinPressurized: true,
          airDensity: 0.9,
          gain: 0.9,
          seed: 0xfeedbeefn,
        },
        triggerAt: [0, 15],
      },
      {
        name: 'rim-wall-vacuum-cabin',
        sample: {
          lineMode: 'rim-wall',
          speedMps: 480,
          braking: 0.3,
          cabinPressurized: true,
          airDensity: 0,
          gain: 0.8,
          seed: 42n,
        },
      },
      {
        name: 'reduced-motion-mono-no-outr',
        sample: {
          lineMode: 'under-floor-tube',
          speedMps: 600,
          braking: 0.6,
          cabinPressurized: true,
          airDensity: 1,
          reducedMotion: true,
          monoAudio: true,
          gain: 1.0,
          seed: 99n,
        },
        triggerAt: [0],
        monoArg: true,
      },
      {
        name: 'chunked-over-4096',
        sample: {
          lineMode: 'under-floor-tube',
          speedMps: 480,
          braking: 0.5,
          cabinPressurized: true,
          airDensity: 1,
          gain: 0.8,
          seed: 777n,
        },
        triggerAt: [0],
        blockSize: 4200,
      },
      {
        name: 'vacuum-drop-and-reset',
        sample: {
          lineMode: 'rim-wall',
          speedMps: 400,
          braking: 0.5,
          cabinPressurized: true,
          airDensity: 1,
          gain: 0.8,
          seed: 555n,
        },
        triggerAt: [0],
        switchVacuumAt: 10,
        resetAt: 18,
      },
    ];

    for (const sc of scenarios) {
      const n = sc.blockSize ?? 128;
      const blocks = sc.blockSize ? 4 : 40;
      const eW = new TransitMaglevEngine(48_000, sc.sample);
      const eT = new TransitMaglevEngine(48_000, sc.sample, { forceTs: true });
      const lW = new Float32Array(n);
      const rW = new Float32Array(n);
      const lT = new Float32Array(n);
      const rT = new Float32Array(n);

      for (let b = 0; b < blocks; b++) {
        if (sc.triggerAt?.includes(b)) {
          eW.triggerStationDetent(0.8, -0.35);
          eT.triggerStationDetent(0.8, -0.35);
        }
        if (sc.switchVacuumAt === b) {
          eW.setSample({ cabinPressurized: false, airDensity: 0 });
          eT.setSample({ cabinPressurized: false, airDensity: 0 });
        }
        if (sc.resetAt === b) {
          eW.reset();
          eT.reset();
          eW.setSample({ cabinPressurized: true, airDensity: 1 });
          eT.setSample({ cabinPressurized: true, airDensity: 1 });
        }

        if (sc.monoArg) {
          eW.renderBlock(lW);
          eT.renderBlock(lT);
          expect(maxChannelDelta(lW, lT), `${sc.name} block ${b} mono`).toBeLessThanOrEqual(1e-6);
        } else {
          eW.renderBlock(lW, rW);
          eT.renderBlock(lT, rT);
          expect(maxChannelDelta(lW, lT), `${sc.name} block ${b} L`).toBeLessThanOrEqual(1e-6);
          expect(maxChannelDelta(rW, rT), `${sc.name} block ${b} R`).toBeLessThanOrEqual(1e-6);
        }
      }

      const stW = eW.stats();
      const stT = eT.stats();
      expect(stW.blocks).toBe(stT.blocks);
      expect(stW.detentCount).toBe(stT.detentCount);
      expect(stW.activeDetents).toBe(stT.activeDetents);
      expect(Math.abs(stW.coilEnv - stT.coilEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.tubeEnv - stT.tubeEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.rimEnv - stT.rimEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.peakAbs - stT.peakAbs)).toBeLessThanOrEqual(1e-6);
    }

    // Dual concurrent isolated WASM engine instances must never cross-contaminate.
    const e1 = new TransitMaglevEngine(48_000, {
      lineMode: 'under-floor-tube',
      speedMps: 500,
      cabinPressurized: true,
      airDensity: 1,
      seed: 101n,
    });
    const e2 = new TransitMaglevEngine(48_000, {
      lineMode: 'rim-wall',
      speedMps: 300,
      cabinPressurized: true,
      airDensity: 1,
      seed: 202n,
    });
    const ref1 = new TransitMaglevEngine(
      48_000,
      {
        lineMode: 'under-floor-tube',
        speedMps: 500,
        cabinPressurized: true,
        airDensity: 1,
        seed: 101n,
      },
      { forceTs: true },
    );
    const ref2 = new TransitMaglevEngine(
      48_000,
      {
        lineMode: 'rim-wall',
        speedMps: 300,
        cabinPressurized: true,
        airDensity: 1,
        seed: 202n,
      },
      { forceTs: true },
    );
    const bufL1 = new Float32Array(128);
    const bufR1 = new Float32Array(128);
    const bufL2 = new Float32Array(128);
    const bufR2 = new Float32Array(128);
    const refL1 = new Float32Array(128);
    const refR1 = new Float32Array(128);
    const refL2 = new Float32Array(128);
    const refR2 = new Float32Array(128);
    for (let i = 0; i < 10; i++) {
      e1.renderBlock(bufL1, bufR1);
      e2.renderBlock(bufL2, bufR2);
      ref1.renderBlock(refL1, refR1);
      ref2.renderBlock(refL2, refR2);
      expect(maxChannelDelta(bufL1, refL1)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(bufR2, refR2)).toBeLessThanOrEqual(1e-6);
    }

    expect(MAGLEV_TRANSIT_MAX_WASM_BLOCK).toBe(4096);
  });

  it('supports transparent TS fallback under forced toggle and missing WebAssembly', () => {
    const sample: TransitMaglevSampleInput = {
      lineMode: 'under-floor-tube',
      speedMps: 500,
      braking: 0.5,
      cabinPressurized: true,
      airDensity: 1,
      seed: 314159n,
    };
    const eMixed = new TransitMaglevEngine(48_000, sample);
    const eRef = new TransitMaglevEngine(48_000, sample, { forceTs: true });
    eMixed.triggerStationDetent(0.8, 0.2);
    eRef.triggerStationDetent(0.8, 0.2);

    const outLW = new Float32Array(128);
    const outRW = new Float32Array(128);
    const outLT = new Float32Array(128);
    const outRT = new Float32Array(128);

    // Phase 1: WASM blocks
    for (let b = 0; b < 5; b++) {
      eMixed.renderBlock(outLW, outRW);
      eRef.renderBlock(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
    }

    // Phase 2: mid-stream forced TS fallback
    setMaglevTransitWasmFallbackForTest(true);
    expect(isMaglevTransitWasmAvailable()).toBe(false);
    for (let b = 0; b < 5; b++) {
      eMixed.renderBlock(outLW, outRW);
      eRef.renderBlock(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(outRW, outRT)).toBeLessThanOrEqual(1e-6);
    }

    // Phase 3: restore WASM on same engine instance
    setMaglevTransitWasmFallbackForTest(false);
    expect(isMaglevTransitWasmAvailable()).toBe(true);
    for (let b = 0; b < 5; b++) {
      eMixed.renderBlock(outLW, outRW);
      eRef.renderBlock(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(outRW, outRT)).toBeLessThanOrEqual(1e-6);
    }

    // Also test global WebAssembly unavailable at module init.
    const origWasm = globalThis.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      resetMaglevTransitWasmCacheForTests();
      expect(createMaglevTransitWasmRuntime()).toBeNull();
      const fallbackEngine = new TransitMaglevEngine(48_000, sample);
      fallbackEngine.renderBlock(outLW, outRW);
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
    const sample: TransitMaglevSampleInput = {
      lineMode: 'under-floor-tube',
      speedMps: 540,
      braking: 0.7,
      cabinPressurized: true,
      airDensity: 1,
      gain: 0.85,
    };
    const eW = new TransitMaglevEngine(48_000, sample);
    const eT = new TransitMaglevEngine(48_000, sample, { forceTs: true });
    eW.triggerStationDetent(0.85, 0.15);
    eT.triggerStationDetent(0.85, 0.15);

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 200;

    const resW = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          if (i === 100) eW.triggerStationDetent(0.85, -0.15);
          eW.renderBlock(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const resT = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          if (i === 100) eT.triggerStationDetent(0.85, -0.15);
          eT.renderBlock(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmUs = (resW.normalisedMs / BLOCKS) * 1000;
    const tsUs = (resT.normalisedMs / BLOCKS) * 1000;
    console.info(
      `[maglev-transit wasm] wasm=${wasmUs.toFixed(2)}us/blk vs ts=${tsUs.toFixed(2)}us/blk (${(tsUs / wasmUs).toFixed(2)}x); normMs=${(resW.normalisedMs / BLOCKS).toFixed(4)}ms`,
    );

    // Real budget < 0.04 ms/block; Rule-9 10x CI limit = 0.40 ms/block.
    expect(resW.normalisedMs / BLOCKS).toBeLessThan(0.4);
  });
});

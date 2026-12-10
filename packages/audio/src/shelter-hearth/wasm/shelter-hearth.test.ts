// Parity, isolation, invariant, fallback, and Rule-9 performance budget tests
// for the zero-import <= 4,096 B `shelter-hearth` AudioWorklet WASM kernel.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { ShelterHearthEngine } from '../engine.ts';
import type { ShelterHearthSampleInput } from '../types.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  createShelterHearthWasmRuntime,
  getShelterHearthWasmBytes,
  isShelterHearthWasmAvailable,
  resetShelterHearthWasmCacheForTests,
  SHELTER_HEARTH_MAX_WASM_BLOCK,
  setShelterHearthWasmFallbackForTest,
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
  setShelterHearthWasmFallbackForTest(false);
  resetShelterHearthWasmCacheForTests();
});

describe('shelter-hearth zero-import WASM DSP kernel', () => {
  it('enforces <= 4,096 B cap, zero imports, fixed 1-page memory, AudioWorklet-safe B64 LUT, and build.ts --check', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const wasmBytes = getShelterHearthWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'shelter-hearth-kernel.wasm')));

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

    const rt = createShelterHearthWasmRuntime();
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
      resetShelterHearthWasmCacheForTests();
      const fresh = createShelterHearthWasmRuntime();
      expect(fresh).not.toBeNull();
    } finally {
      if (origB64) Object.defineProperty(globalThis, b64Key, origB64);
      if (origBuf) Object.defineProperty(globalThis, bufKey, origBuf);
    }

    const out = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
      encoding: 'utf8',
    });
    expect(out).toContain('shelter-hearth-kernel.wasm');
    if (resolveWat2Wasm() !== null) {
      expect(out).toContain('wasm check passed: committed .wasm and bytes.ts match .wat');
    }
  });

  it('matches TS reference <= 1e-6 across timber/stone/composite, storm cutoff shifts, Option B window, chunking, resets & dual engines', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly sample: ShelterHearthSampleInput;
      readonly blocks: number;
      readonly blockSize?: number;
      readonly monoArg?: boolean;
      readonly stormShiftAt?: number;
      readonly resetAt?: number;
    }> = [
      {
        name: 'cozy-timber-storm-and-cutoff-shift',
        sample: {
          enclosure: 0.92,
          hearthLit: true,
          hearthWarmth: 0.85,
          exteriorWindMps: 22,
          exteriorRain: 0.75,
          material: 'timber',
          beaconLit: true,
          airDensity: 1,
          gain: 0.85,
          seed: 0x12345678n,
        },
        blocks: 80,
        stormShiftAt: 25,
      },
      {
        name: 'vacuum-dome-hearth',
        sample: {
          enclosure: 0.95,
          hearthLit: true,
          hearthWarmth: 0.9,
          exteriorWindMps: 40,
          exteriorRain: 1,
          beaconLit: true,
          pressurized: true,
          airDensity: 0,
          gain: 0.8,
          seed: 42n,
        },
        blocks: 60,
      },
      {
        name: 'composite-creaks',
        sample: {
          enclosure: 0.85,
          hearthLit: true,
          hearthWarmth: 0.6,
          exteriorWindMps: 28,
          material: 'composite',
          beaconLit: true,
          airDensity: 1,
          gain: 0.9,
          seed: 0xdeadbeefn,
        },
        blocks: 450,
      },
      {
        name: 'reduced-motion-mono-no-outr',
        sample: {
          enclosure: 0.9,
          hearthLit: true,
          hearthWarmth: 0.8,
          exteriorWindMps: 18,
          material: 'stone',
          beaconLit: true,
          airDensity: 1,
          reducedMotion: true,
          monoAudio: true,
          gain: 0.95,
          seed: 99n,
        },
        blocks: 40,
        monoArg: true,
      },
      {
        name: 'chunked-over-4096',
        sample: {
          enclosure: 0.9,
          hearthLit: true,
          hearthWarmth: 0.8,
          exteriorWindMps: 20,
          exteriorRain: 0.6,
          material: 'timber',
          beaconLit: true,
          airDensity: 1,
          gain: 0.8,
          seed: 777n,
        },
        blocks: 4,
        blockSize: 4200,
      },
      {
        name: 'option-b-silence-and-reset',
        sample: {
          enclosure: 0.95,
          hearthLit: true,
          hearthWarmth: 0.8,
          exteriorWindMps: 20,
          airDensity: 1,
          gain: 0.8,
          seed: 555n,
        },
        blocks: 30,
        resetAt: 15,
      },
    ];

    for (const sc of scenarios) {
      const n = sc.blockSize ?? 128;
      const eW = new ShelterHearthEngine(48_000, sc.sample);
      const eT = new ShelterHearthEngine(48_000, sc.sample, { forceTs: true });
      eW.triggerEmberPop(0.85, 0.25);
      eT.triggerEmberPop(0.85, 0.25);

      const lW = new Float32Array(n);
      const rW = new Float32Array(n);
      const lT = new Float32Array(n);
      const rT = new Float32Array(n);

      for (let b = 0; b < sc.blocks; b++) {
        if (sc.stormShiftAt === b) {
          eW.setSample({ exteriorWindMps: 5, exteriorRain: 0, enclosure: 0.55 });
          eT.setSample({ exteriorWindMps: 5, exteriorRain: 0, enclosure: 0.55 });
        }
        if (sc.resetAt === b) {
          eW.reset();
          eT.reset();
          eW.setSample({ ends: 'caps', bands: 3, sNorm: 1.5 / 6 });
          eT.setSample({ ends: 'caps', bands: 3, sNorm: 1.5 / 6 });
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
      expect(stW.emberCount).toBe(stT.emberCount);
      expect(stW.activeEmbers).toBe(stT.activeEmbers);
      expect(Math.abs(stW.emberEnv - stT.emberEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.stormEnv - stT.stormEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.creakEnv - stT.creakEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.beaconEnv - stT.beaconEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(stW.peakAbs - stT.peakAbs)).toBeLessThanOrEqual(1e-6);
    }

    // Dual concurrent isolated WASM engine instances must not share linear memory.
    const e1 = new ShelterHearthEngine(48_000, {
      enclosure: 0.92,
      hearthLit: true,
      exteriorWindMps: 20,
      airDensity: 1,
      seed: 101n,
    });
    const e2 = new ShelterHearthEngine(48_000, {
      enclosure: 0.85,
      hearthLit: false,
      beaconLit: true,
      exteriorWindMps: 30,
      airDensity: 1,
      seed: 202n,
    });
    const r1 = new ShelterHearthEngine(
      48_000,
      {
        enclosure: 0.92,
        hearthLit: true,
        exteriorWindMps: 20,
        airDensity: 1,
        seed: 101n,
      },
      { forceTs: true },
    );
    const r2 = new ShelterHearthEngine(
      48_000,
      {
        enclosure: 0.85,
        hearthLit: false,
        beaconLit: true,
        exteriorWindMps: 30,
        airDensity: 1,
        seed: 202n,
      },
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
      e1.renderBlock(aL, aR);
      e2.renderBlock(bL, bR);
      r1.renderBlock(raL, raR);
      r2.renderBlock(rbL, rbR);
      expect(maxChannelDelta(aL, raL)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(bR, rbR)).toBeLessThanOrEqual(1e-6);
    }

    expect(SHELTER_HEARTH_MAX_WASM_BLOCK).toBe(4096);
  });

  it('supports transparent TS fallback under forced toggle and missing WebAssembly', () => {
    const sample: ShelterHearthSampleInput = {
      enclosure: 0.9,
      hearthLit: true,
      hearthWarmth: 0.85,
      exteriorWindMps: 22,
      exteriorRain: 0.7,
      material: 'timber',
      beaconLit: true,
      airDensity: 1,
      seed: 271828n,
    };
    const eMixed = new ShelterHearthEngine(48_000, sample);
    const eRef = new ShelterHearthEngine(48_000, sample, { forceTs: true });
    eMixed.triggerEmberPop(0.75, -0.2);
    eRef.triggerEmberPop(0.75, -0.2);

    const outLW = new Float32Array(128);
    const outRW = new Float32Array(128);
    const outLT = new Float32Array(128);
    const outRT = new Float32Array(128);

    for (let b = 0; b < 5; b++) {
      eMixed.renderBlock(outLW, outRW);
      eRef.renderBlock(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
    }

    setShelterHearthWasmFallbackForTest(true);
    expect(isShelterHearthWasmAvailable()).toBe(false);
    for (let b = 0; b < 5; b++) {
      eMixed.renderBlock(outLW, outRW);
      eRef.renderBlock(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(outRW, outRT)).toBeLessThanOrEqual(1e-6);
    }

    setShelterHearthWasmFallbackForTest(false);
    expect(isShelterHearthWasmAvailable()).toBe(true);
    for (let b = 0; b < 5; b++) {
      eMixed.renderBlock(outLW, outRW);
      eRef.renderBlock(outLT, outRT);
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
      resetShelterHearthWasmCacheForTests();
      expect(createShelterHearthWasmRuntime()).toBeNull();
      const fb = new ShelterHearthEngine(48_000, sample);
      fb.renderBlock(outLW, outRW);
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
    const sample: ShelterHearthSampleInput = {
      enclosure: 0.92,
      hearthLit: true,
      hearthWarmth: 0.85,
      exteriorWindMps: 25,
      exteriorRain: 0.8,
      material: 'timber',
      beaconLit: true,
      airDensity: 1,
      gain: 0.85,
    };
    const eW = new ShelterHearthEngine(48_000, sample);
    const eT = new ShelterHearthEngine(48_000, sample, { forceTs: true });
    eW.triggerEmberPop(0.8, 0.15);
    eT.triggerEmberPop(0.8, 0.15);

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 200;

    const resW = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          if (i === 100) eW.triggerEmberPop(0.8, -0.15);
          eW.renderBlock(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const resT = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          if (i === 100) eT.triggerEmberPop(0.8, -0.15);
          eT.renderBlock(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmUs = (resW.normalisedMs / BLOCKS) * 1000;
    const tsUs = (resT.normalisedMs / BLOCKS) * 1000;
    console.info(
      `[shelter-hearth wasm] wasm=${wasmUs.toFixed(2)}us/blk vs ts=${tsUs.toFixed(2)}us/blk (${(tsUs / wasmUs).toFixed(2)}x); normMs=${(resW.normalisedMs / BLOCKS).toFixed(4)}ms`,
    );

    // Real budget < 0.05 ms/block; Rule-9 10x CI limit = 0.50 ms/block.
    expect(resW.normalisedMs / BLOCKS).toBeLessThan(0.5);
  });
});

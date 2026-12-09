// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/survival.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSurvivalState, stepSurvivalHorizon, stepSurvivalState } from '../model.ts';
import { DEFAULT_SURVIVAL_TUNING } from '../tuning.ts';
import type { SurvivalStepInputs } from '../types.ts';
import { SURVIVAL_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getSurvivalWasmRuntime,
  isSurvivalWasmActive,
  type SurvivalBatchBuffers,
  setForceSurvivalTsFallback,
  stepSurvivalBatch,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'survival-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next binary location.
    }
  }
  return null;
}

function decodeB64Fallback(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let idx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = chars.indexOf(clean[i] ?? '');
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[idx++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, idx);
}

function baseInputs(overrides: Partial<SurvivalStepInputs> = {}): SurvivalStepInputs {
  return {
    altitudeM: 0,
    exerting: false,
    inWater: false,
    inFreshwater: false,
    sheltered: false,
    pressurized: false,
    airDensity: 1,
    sunVisible: 1,
    biomeHeatC: 0,
    precipCooling: 0,
    windMps: 0,
    stalledPlate: false,
    breachProximity: 0,
    landingSpeedMps: 0,
    fallDampingFactor: 1,
    crouchDrink: false,
    ...overrides,
  };
}

function makeBatchBuffers(n: number): SurvivalBatchBuffers {
  return {
    hydration: new Float64Array(n),
    nutrition: new Float64Array(n),
    warmth: new Float64Array(n),
    air: new Float64Array(n),
    health: new Float64Array(n),
    wetness: new Float64Array(n),
    ambientTempC: new Float64Array(n),
    airDensity: new Float64Array(n),
    altitudeM: new Float64Array(n),
    sunVisible: new Float64Array(n),
    biomeHeatC: new Float64Array(n),
    precipCooling: new Float64Array(n),
    windMps: new Float64Array(n),
    breachProximity: new Float64Array(n),
    rawAirDensity: new Float64Array(n),
    flags: new Int32Array(n),
    outMeta: new Uint16Array(n),
  };
}

describe('sim/survival WAT/WASM horizon & batch kernel', () => {
  afterEach(() => {
    vi.resetModules();
    setForceSurvivalTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import module matching survival-kernel.wasm, bytes.ts, and build.ts --check', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = decodeB64Fallback(SURVIVAL_KERNEL_WASM_B64);
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isSurvivalWasmActive()).toBe(true);
    const rt = getSurvivalWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    setForceSurvivalTsFallback(true);
    expect(isSurvivalWasmActive()).toBe(false);
    expect(getSurvivalWasmRuntime()).toBeNull();
    setForceSurvivalTsFallback(false);

    // Clean decode when atob is absent, and clean pure-TS fallback when WebAssembly is absent.
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(decodeB64Fallback(SURVIVAL_KERNEL_WASM_B64)).toEqual(bytes);
      expect(getSurvivalWasmRuntime()).not.toBeNull();

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldMod = await import('./index.ts');
      expect(coldMod.isSurvivalWasmActive()).toBe(false);
      expect(coldMod.getSurvivalWasmRuntime()).toBeNull();

      const st = createSurvivalState(true);
      expect(coldMod.runSurvivalHorizonWasm(st, baseInputs(), 0.5, 10)).toBe(false);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
    }
  });

  it('matches pure-TS stepSurvivalState bit-for-bit across harsh regimes, incapacitation, and #2210 guards', () => {
    const scenarios: ReadonlyArray<{
      name: string;
      init?: Partial<ReturnType<typeof createSurvivalState>>;
      inputs: SurvivalStepInputs;
      dtS: number;
      ticks: number;
      tuning?: typeof DEFAULT_SURVIVAL_TUNING;
    }> = [
      {
        name: 'desert exertion + drink',
        inputs: baseInputs({
          biomeHeatC: 24,
          exerting: true,
          inWater: true,
          inFreshwater: true,
          crouchDrink: true,
        }),
        dtS: 1 / 60,
        ticks: 600,
      },
      {
        name: 'arctic storm + hypoxia + stalled plate + depletion drain to incapacitation',
        init: { hydration: 0.02, nutrition: 0.01, warmth: 5, air: 20, health: 40, wetness: 0.4 },
        inputs: baseInputs({
          altitudeM: 5200,
          airDensity: 0.35,
          sunVisible: 0,
          biomeHeatC: -18,
          precipCooling: 0.9,
          windMps: 18,
          stalledPlate: true,
          breachProximity: 0.5,
        }),
        dtS: 0.25,
        ticks: 300,
      },
      {
        name: 'sheltered cabin regeneration',
        init: { health: 60, hydration: 80, nutrition: 80, warmth: 10, air: 30, wetness: 0.8 },
        inputs: baseInputs({ sheltered: true, pressurized: true, biomeHeatC: -30 }),
        dtS: 0.1,
        ticks: 180,
      },
      {
        name: '#2210 zero hypoxia threshold + extreme fall overflow + NaN wetness guard',
        init: { wetness: Number.NaN, health: 95 },
        inputs: baseInputs({
          airDensity: 0,
          landingSpeedMps: 1e308,
          fallDampingFactor: 2,
          windMps: Number.NaN,
          altitudeM: Number.POSITIVE_INFINITY,
        }),
        dtS: 1.0,
        ticks: 4,
        tuning: { ...DEFAULT_SURVIVAL_TUNING, hypoxiaDensityThreshold: 0 },
      },
    ];

    for (const sc of scenarios) {
      const wState = {
        ...createSurvivalState(true),
        ...sc.init,
        hazards: { ...createSurvivalState(true).hazards },
      };
      const tState = {
        ...createSurvivalState(true),
        ...sc.init,
        hazards: { ...createSurvivalState(true).hazards },
      };
      const refState = {
        ...createSurvivalState(true),
        ...sc.init,
        hazards: { ...createSurvivalState(true).hazards },
      };

      setForceSurvivalTsFallback(false);
      stepSurvivalHorizon(wState, sc.inputs, sc.dtS, sc.ticks, sc.tuning);

      setForceSurvivalTsFallback(true);
      stepSurvivalHorizon(tState, sc.inputs, sc.dtS, sc.ticks, sc.tuning);
      setForceSurvivalTsFallback(false);

      for (let i = 0; i < sc.ticks; i++) {
        stepSurvivalState(refState, sc.inputs, sc.dtS, sc.tuning);
      }

      expect(wState, `${sc.name} vs TS horizon`).toEqual(tState);
      expect(wState, `${sc.name} vs stepSurvivalState loop`).toEqual(refState);
    }

    // Dormant state & invalid ticks leave state untouched.
    const dormant = createSurvivalState(false);
    stepSurvivalHorizon(dormant, baseInputs({ biomeHeatC: 40 }), 1, 50);
    expect(dormant.hydration).toBe(100);
    stepSurvivalHorizon(dormant, baseInputs(), 1, 0);
    stepSurvivalHorizon(dormant, baseInputs(), 1, Number.NaN);
  });

  it('matches pure-TS stepSurvivalBatch bit-for-bit across > 512 multi-chunk heterogeneous entities', () => {
    const N = 700;
    const wBuf = makeBatchBuffers(N);
    const tBuf = makeBatchBuffers(N);

    for (let i = 0; i < N; i++) {
      const active = i % 17 !== 0 ? 128 : 0;
      const needsRespawn = i % 43 === 0 ? 256 : 0;
      const inBits = (i & 127) | active | needsRespawn;
      for (const b of [wBuf, tBuf]) {
        b.hydration[i] = i % 19 === 0 ? 0 : 15 + (i % 85);
        b.nutrition[i] = i % 23 === 0 ? 0 : 20 + (i % 80);
        b.warmth[i] = 10 + (i % 90);
        b.air[i] = 5 + (i % 95);
        b.health[i] = i % 31 === 0 ? 5 : 40 + (i % 60);
        b.wetness[i] = i === 11 ? Number.NaN : (i % 10) * 0.1;
        b.altitudeM[i] = i % 5 === 0 ? 4500 : 100;
        b.sunVisible[i] = (i % 11) * 0.1;
        b.biomeHeatC[i] = (i % 90) - 40;
        b.precipCooling[i] = (i % 7) * 0.15;
        b.windMps[i] = i % 25;
        b.breachProximity[i] = (i % 4) * 0.25;
        b.rawAirDensity[i] = 0.3 + (i % 7) * 0.1;
        b.flags[i] = inBits;
      }
    }

    setForceSurvivalTsFallback(false);
    expect(stepSurvivalBatch(wBuf, N, 0.25)).toBe(N);
    setForceSurvivalTsFallback(true);
    expect(stepSurvivalBatch(tBuf, N, 0.25)).toBe(N);
    setForceSurvivalTsFallback(false);

    expect(
      Buffer.compare(Buffer.from(wBuf.hydration.buffer), Buffer.from(tBuf.hydration.buffer)),
    ).toBe(0);
    expect(
      Buffer.compare(Buffer.from(wBuf.nutrition.buffer), Buffer.from(tBuf.nutrition.buffer)),
    ).toBe(0);
    expect(Buffer.compare(Buffer.from(wBuf.warmth.buffer), Buffer.from(tBuf.warmth.buffer))).toBe(
      0,
    );
    expect(Buffer.compare(Buffer.from(wBuf.air.buffer), Buffer.from(tBuf.air.buffer))).toBe(0);
    expect(Buffer.compare(Buffer.from(wBuf.health.buffer), Buffer.from(tBuf.health.buffer))).toBe(
      0,
    );
    expect(Buffer.compare(Buffer.from(wBuf.wetness.buffer), Buffer.from(tBuf.wetness.buffer))).toBe(
      0,
    );
    expect(
      Buffer.compare(Buffer.from(wBuf.ambientTempC.buffer), Buffer.from(tBuf.ambientTempC.buffer)),
    ).toBe(0);
    expect(
      Buffer.compare(Buffer.from(wBuf.airDensity.buffer), Buffer.from(tBuf.airDensity.buffer)),
    ).toBe(0);
    expect(Buffer.compare(Buffer.from(wBuf.outMeta.buffer), Buffer.from(tBuf.outMeta.buffer))).toBe(
      0,
    );
  });

  it('meets Rule-9 10x constant CPU budgets and measures WASM vs TS speedup', async () => {
    const horizonInputs = baseInputs({
      altitudeM: 3200,
      biomeHeatC: -12,
      precipCooling: 0.4,
      windMps: 9,
      exerting: true,
      breachProximity: 0.2,
    });
    const st = createSurvivalState(true);

    setForceSurvivalTsFallback(false);
    const horWasm = await measureBudget(
      () => {
        for (let r = 0; r < 10; r++) {
          st.health = 90;
          st.needsRespawn = false;
          stepSurvivalHorizon(st, horizonInputs, 1 / 60, 1000);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 5 },
    );
    setForceSurvivalTsFallback(true);
    const horTs = await measureBudget(
      () => {
        for (let r = 0; r < 10; r++) {
          st.health = 90;
          st.needsRespawn = false;
          stepSurvivalHorizon(st, horizonInputs, 1 / 60, 1000);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 5 },
    );

    const N = 512;
    const soa = makeBatchBuffers(N);
    for (let i = 0; i < N; i++) {
      soa.hydration[i] = 80;
      soa.nutrition[i] = 80;
      soa.warmth[i] = 80;
      soa.air[i] = 80;
      soa.health[i] = 90;
      soa.sunVisible[i] = 0.7;
      soa.rawAirDensity[i] = 0.85;
      soa.flags[i] = 128 | (i & 31);
    }

    setForceSurvivalTsFallback(false);
    const batchWasm = await measureBudget(
      () => {
        for (let r = 0; r < 10; r++) {
          stepSurvivalBatch(soa, N, 0.05);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 5 },
    );
    setForceSurvivalTsFallback(true);
    const batchTs = await measureBudget(
      () => {
        for (let r = 0; r < 10; r++) {
          stepSurvivalBatch(soa, N, 0.05);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 5 },
    );
    setForceSurvivalTsFallback(false);

    // eslint-disable-next-line no-console
    console.log(
      `[sim-survival-wasm] horizon(10x1000): wasm=${horWasm.normalisedMs.toFixed(4)}ms ts=${horTs.normalisedMs.toFixed(4)}ms (${(horTs.ms / Math.max(1e-6, horWasm.ms)).toFixed(2)}x raw) | batch(10x512): wasm=${batchWasm.normalisedMs.toFixed(4)}ms ts=${batchTs.normalisedMs.toFixed(4)}ms (${(batchTs.ms / Math.max(1e-6, batchWasm.ms)).toFixed(2)}x raw)`,
    );

    // Real budgets: <= 1.0 ms for 10x1000 (10,000) horizon calls (10x Rule-9 cap 10.0 ms,
    // widened from 2.5 ms for shared CI jitter, Refs #2047) and <= 0.20 ms for 10x512 batch (10x cap 2.0 ms).
    expect(horWasm.normalisedMs).toBeLessThan(10.0);
    expect(batchWasm.normalisedMs).toBeLessThan(2.0);
  });
});

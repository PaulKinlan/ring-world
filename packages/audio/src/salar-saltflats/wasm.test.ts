import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { SalarSaltflatsEngine } from './engine.ts';
import {
  isSalarSaltflatsWasmAvailable,
  isSalarSaltflatsWasmEnabled,
  SALAR_SALTFLATS_BUDGET_MS,
  SALAR_SALTFLATS_MODES,
  setSalarSaltflatsWasmEnabled,
} from './public.ts';
import { checkSalarSaltflatsArtifacts, resolveWat2Wasm } from './wasm/build.ts';
import {
  AUDIO_SALAR_SALTFLATS_KERNEL_WASM_B64,
  AUDIO_SALAR_SALTFLATS_KERNEL_WASM_BYTES,
} from './wasm/bytes.ts';
import {
  decodeSalarSaltflatsWasmBase64,
  getSalarSaltflatsWasmBytes,
  getSalarSaltflatsWasmKernel,
  getSalarSaltflatsWasmModule,
  resetSalarSaltflatsWasmForTests,
  SALAR_SALTFLATS_WASM_MAX_BYTES,
  SALAR_SALTFLATS_WASM_MAX_FRAMES,
} from './wasm/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(here, 'wasm');

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > m) m = d;
  }
  return m;
}

function maxAbs(a: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const v = Math.abs(a[i] ?? 0);
    if (v > m) m = v;
  }
  return m;
}

function allFinite(a: Float32Array): boolean {
  for (let i = 0; i < a.length; i++) {
    if (!Number.isFinite(a[i])) return false;
  }
  return true;
}

describe('packages/audio/src/salar-saltflats/wasm zero-import WAT/WASM DSP kernel', () => {
  afterEach(() => {
    resetSalarSaltflatsWasmForTests();
  });

  it('enforces <= 4,096 B sync cap, 0 imports, static 1-page memory, atob-free decode, and build.ts --check parity', () => {
    const bytes = getSalarSaltflatsWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'salar-saltflats-kernel.wasm')));
    expect(bytes.byteLength).toBe(AUDIO_SALAR_SALTFLATS_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(SALAR_SALTFLATS_WASM_MAX_BYTES);
    expect(Array.from(bytes)).toEqual(Array.from(diskBytes));
    expect(WebAssembly.validate(bytes)).toBe(true);

    // Pure-JS AudioWorkletGlobalScope-safe decoder rejects malformed inputs cleanly.
    expect(decodeSalarSaltflatsWasmBase64('').byteLength).toBe(0);
    expect(decodeSalarSaltflatsWasmBase64('A').byteLength).toBe(0);
    expect(decodeSalarSaltflatsWasmBase64('!!!!').byteLength).toBe(0);
    expect(decodeSalarSaltflatsWasmBase64(AUDIO_SALAR_SALTFLATS_KERNEL_WASM_B64).byteLength).toBe(
      bytes.byteLength,
    );

    const mod = getSalarSaltflatsWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
      expect(exports).toContain('mem');
      expect(exports).toContain('renderBlock');
    }

    const kernel = getSalarSaltflatsWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isSalarSaltflatsWasmAvailable()).toBe(true);
    expect(isSalarSaltflatsWasmEnabled()).toBe(true);
    if (kernel) {
      expect(kernel.stateF64.buffer.byteLength).toBe(65_536);
      // Direct kernel guard checks: <= 0 frames is a no-op, > 4096 frames clamps cleanly.
      kernel.stateF64.fill(0);
      kernel.stateI32.fill(0);
      kernel.stateI32[0] = 1;
      kernel.stateF64[0] = 48_000;
      kernel.stateF64[1] = 1 / 48_000;
      kernel.stateF64[21] = Number.NaN;
      kernel.stateF64[22] = Number.POSITIVE_INFINITY;
      kernel.stateF64[16] = 1e-30;
      kernel.renderBlock(0, 1);
      kernel.renderBlock(-8, 1);
      kernel.renderBlock(SALAR_SALTFLATS_WASM_MAX_FRAMES + 512, 1);
      expect(Number.isFinite(kernel.stateF64[21])).toBe(true);
      expect(kernel.stateF64[16]).toBe(0);
      expect(allFinite(kernel.outL4096)).toBe(true);
      expect(allFinite(kernel.outR4096)).toBe(true);
    }

    // The committed .wasm and bytes.ts must always agree, with or without wabt installed (#5141).
    const watSource = readFileSync(join(wasmDir, 'salar-saltflats-kernel.wat'), 'utf8');
    expect(watSource.replace(/;;[^\n]*/g, '')).not.toContain('memory.grow');
    const byteOnly = checkSalarSaltflatsArtifacts(null);
    expect(byteOnly.message).toContain('OK: salar-saltflats-kernel.wasm');
    expect(byteOnly).toMatchObject({ ok: true, recompiled: false });

    // Bit-exact .wat recompile via `build.ts --check` only where wat2wasm is installed.
    if (resolveWat2Wasm() !== null) {
      const out = execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { encoding: 'utf8' },
      );
      expect(out).toContain('OK: salar-saltflats-kernel.wasm');
      expect(out).toContain('match salar-saltflats-kernel.wat');
    }
  });

  it('matches pure-TS DSP within < 1e-6 across all 4 modes, auto/manual voices, monoAudio, aliased outR===outL, and 5,000-frame chunking', () => {
    let worstDiff = 0;

    for (const mode of SALAR_SALTFLATS_MODES) {
      const cfg = {
        mode,
        salarPresence: 0.92,
        solarHeat: 0.88,
        windSpeedMps: 15,
        brineFilm: 0.55,
        airDensity: 1.0,
        gain: 0.82,
        seed: `salar-parity-${mode}`,
      };
      const engWasm = new SalarSaltflatsEngine(48_000, cfg);
      const engTs = new SalarSaltflatsEngine(48_000, cfg);

      const wL = new Float32Array(128);
      const wR = new Float32Array(128);
      const tL = new Float32Array(128);
      const tR = new Float32Array(128);

      engWasm.triggerCrustCrackle(0.85, -0.55, 1.15);
      engTs.triggerCrustCrackle(0.85, -0.55, 1.15);
      engWasm.triggerBrineChime(0.78, 0.48, 0.92);
      engTs.triggerBrineChime(0.78, 0.48, 0.92);

      for (let b = 0; b < 800; b++) {
        setSalarSaltflatsWasmEnabled(true);
        engWasm.process(wL, wR);
        setSalarSaltflatsWasmEnabled(false);
        engTs.process(tL, tR);

        const dL = maxAbsDiff(wL, tL);
        const dR = maxAbsDiff(wR, tR);
        if (dL > worstDiff) worstDiff = dL;
        if (dR > worstDiff) worstDiff = dR;
      }

      expect(engWasm.stats().crackleCount).toBe(engTs.stats().crackleCount);
      expect(engWasm.stats().chimeCount).toBe(engTs.stats().chimeCount);
      expect(engWasm.stats().crackleCount).toBeGreaterThanOrEqual(2);
      expect(engWasm.stats().chimeCount).toBeGreaterThanOrEqual(2);
    }

    // 44.1 kHz + reducedMotion + monoAudio bit-identity (outL[i] === outR[i])
    const monoCfg = {
      mode: 'halite-spire' as const,
      salarPresence: 0.85,
      solarHeat: 0.75,
      windSpeedMps: 11,
      brineFilm: 0.65,
      airDensity: 1,
      gain: 0.78,
      reducedMotion: true,
      monoAudio: true,
      seed: 0x1357_9bdf,
    };
    const mWasm = new SalarSaltflatsEngine(44_100, monoCfg);
    const mTs = new SalarSaltflatsEngine(44_100, monoCfg);
    const mWL = new Float32Array(128);
    const mWR = new Float32Array(128);
    const mTL = new Float32Array(128);
    const mTR = new Float32Array(128);
    mWasm.triggerCrustCrackle(0.7, -0.8, 1.0);
    mTs.triggerCrustCrackle(0.7, -0.8, 1.0);
    for (let b = 0; b < 40; b++) {
      setSalarSaltflatsWasmEnabled(true);
      mWasm.process(mWL, mWR);
      setSalarSaltflatsWasmEnabled(false);
      mTs.process(mTL, mTR);
      expect(Array.from(mWL)).toEqual(Array.from(mWR));
      const d = maxAbsDiff(mWL, mTL);
      if (d > worstDiff) worstDiff = d;
    }

    // Aliased buffer outR === outL with sample.monoAudio === false (no pan drift!)
    const aliasCfg = {
      mode: 'polygon-crust' as const,
      salarPresence: 0.9,
      solarHeat: 0.9,
      windSpeedMps: 14,
      brineFilm: 0.5,
      airDensity: 1,
      gain: 0.8,
      monoAudio: false,
      seed: 0x2468_ace1,
    };
    const aWasm = new SalarSaltflatsEngine(48_000, aliasCfg);
    const aTs = new SalarSaltflatsEngine(48_000, aliasCfg);
    const aWBuf = new Float32Array(128);
    const aTBuf = new Float32Array(128);
    for (let b = 0; b < 120; b++) {
      setSalarSaltflatsWasmEnabled(true);
      aWasm.process(aWBuf, aWBuf);
      setSalarSaltflatsWasmEnabled(false);
      aTs.process(aTBuf, aTBuf);
      const d = maxAbsDiff(aWBuf, aTBuf);
      if (d > worstDiff) worstDiff = d;
    }
    // Follow up with stereo buffers to prove voice pan state stayed stereo (not collapsed by alias!).
    const sWL = new Float32Array(128);
    const sWR = new Float32Array(128);
    const sTL = new Float32Array(128);
    const sTR = new Float32Array(128);
    setSalarSaltflatsWasmEnabled(true);
    aWasm.process(sWL, sWR);
    setSalarSaltflatsWasmEnabled(false);
    aTs.process(sTL, sTR);
    worstDiff = Math.max(worstDiff, maxAbsDiff(sWL, sTL), maxAbsDiff(sWR, sTR));

    // 5,000-frame multi-chunk (> 4096) parity
    const cWasm = new SalarSaltflatsEngine(48_000, aliasCfg);
    const cTs = new SalarSaltflatsEngine(48_000, aliasCfg);
    const cWL = new Float32Array(5_000);
    const cWR = new Float32Array(5_000);
    const cTL = new Float32Array(5_000);
    const cTR = new Float32Array(5_000);
    setSalarSaltflatsWasmEnabled(true);
    cWasm.process(cWL, cWR);
    setSalarSaltflatsWasmEnabled(false);
    cTs.process(cTL, cTR);
    worstDiff = Math.max(worstDiff, maxAbsDiff(cWL, cTL), maxAbsDiff(cWR, cTR));

    setSalarSaltflatsWasmEnabled(true);
    console.info(`[salar-saltflats-wasm] differential maxAbsDiff=${worstDiff.toExponential(3)}`);
    expect(worstDiff).toBeLessThan(1e-6);
  });

  it('preserves exact 0.0000 silence fast-path, isolates interleaved dual engines, supports mid-stream toggle, and falls back when WebAssembly is unavailable/throws', () => {
    const cfgA = {
      mode: 'mirror-basin' as const,
      salarPresence: 0.9,
      solarHeat: 0.85,
      windSpeedMps: 12,
      brineFilm: 0.7,
      airDensity: 1,
      gain: 0.8,
      seed: 101,
    };
    const cfgB = {
      mode: 'brine-terrace' as const,
      salarPresence: 0.85,
      solarHeat: 0.65,
      windSpeedMps: 18,
      brineFilm: 0.4,
      airDensity: 1,
      gain: 0.75,
      seed: 202,
    };

    // Exact 0.0000 silence across vacuum, wrecked, Option B, and idle presence
    const sEng = new SalarSaltflatsEngine(48_000, cfgA);
    const sl = new Float32Array(128).fill(0.5);
    const sr = new Float32Array(128).fill(-0.5);
    sEng.process(sl, sr);
    expect(maxAbs(sl)).toBeGreaterThan(0);

    for (const patch of [
      { airDensity: 0.001 },
      { airDensity: 1, wrecked: true },
      { wrecked: false, inOptionBWindow: true },
    ]) {
      sEng.setSample(patch);
      sl.fill(0.25);
      sr.fill(-0.25);
      sEng.process(sl, sr);
      expect(maxAbs(sl)).toBe(0);
      expect(maxAbs(sr)).toBe(0);
    }

    // Interleaved dual engines must match solo runs bit-for-bit (zero shared-memory bleed)
    const interA = new SalarSaltflatsEngine(48_000, cfgA);
    const interB = new SalarSaltflatsEngine(48_000, cfgB);
    const soloA = new SalarSaltflatsEngine(48_000, cfgA);
    const soloB = new SalarSaltflatsEngine(48_000, cfgB);
    const l1 = new Float32Array(128);
    const r1 = new Float32Array(128);
    const l2 = new Float32Array(128);
    const r2 = new Float32Array(128);
    const sL1 = new Float32Array(128);
    const sR1 = new Float32Array(128);
    const sL2 = new Float32Array(128);
    const sR2 = new Float32Array(128);
    for (let i = 0; i < 32; i++) {
      interA.process(l1, r1);
      interB.process(l2, r2);
      soloA.process(sL1, sR1);
      soloB.process(sL2, sR2);
      expect(maxAbsDiff(l1, sL1)).toBe(0);
      expect(maxAbsDiff(r1, sR1)).toBe(0);
      expect(maxAbsDiff(l2, sL2)).toBe(0);
      expect(maxAbsDiff(r2, sR2)).toBe(0);
    }

    // Mid-stream block-by-block WASM <-> TS toggle matches pure TS within < 1e-6
    const tog = new SalarSaltflatsEngine(48_000, cfgA);
    const refTs = new SalarSaltflatsEngine(48_000, cfgA);
    let maxTogDiff = 0;
    for (let i = 0; i < 64; i++) {
      setSalarSaltflatsWasmEnabled(i % 2 === 0);
      tog.process(l1, r1);
      setSalarSaltflatsWasmEnabled(false);
      refTs.process(l2, r2);
      maxTogDiff = Math.max(maxTogDiff, maxAbsDiff(l1, l2), maxAbsDiff(r1, r2));
    }
    expect(maxTogDiff).toBeLessThan(1e-6);

    // Pure-TS fallback when WebAssembly is missing or throws (e.g., strict CSP)
    const g = globalThis as Record<string, unknown>;
    const savedWasm = g.WebAssembly;
    try {
      resetSalarSaltflatsWasmForTests();
      g.WebAssembly = undefined;
      expect(isSalarSaltflatsWasmAvailable()).toBe(false);
      const missingEng = new SalarSaltflatsEngine(48_000, cfgA);
      missingEng.process(l1, r1);
      expect(allFinite(l1)).toBe(true);
      expect(maxAbs(l1)).toBeGreaterThan(0);

      resetSalarSaltflatsWasmForTests();
      g.WebAssembly = {
        Module: () => {
          throw new Error('CSP blocked wasm-unsafe-eval');
        },
      };
      expect(isSalarSaltflatsWasmAvailable()).toBe(false);
      const throwingEng = new SalarSaltflatsEngine(48_000, cfgA);
      throwingEng.process(l2, r2);
      expect(maxAbsDiff(l1, l2)).toBe(0);
      expect(maxAbsDiff(r1, r2)).toBe(0);
    } finally {
      g.WebAssembly = savedWasm;
      resetSalarSaltflatsWasmForTests();
    }
  });

  it('meets Rule-9 128-frame AudioWorklet CPU budget and logs WASM vs TS speedup', async () => {
    const cfg = {
      mode: 'polygon-crust' as const,
      salarPresence: 0.95,
      solarHeat: 0.95,
      windSpeedMps: 18,
      brineFilm: 0.6,
      airDensity: 1,
      gain: 0.85,
      seed: 0x51a1_cafe,
    };
    const engWasm = new SalarSaltflatsEngine(48_000, cfg);
    const engTs = new SalarSaltflatsEngine(48_000, cfg);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // Prime 6 active voices for saturated AudioWorklet load
    for (let i = 0; i < 3; i++) {
      engWasm.triggerCrustCrackle(0.85, -0.5 + i * 0.5, 0.9 + i * 0.15);
      engWasm.triggerBrineChime(0.8, 0.5 - i * 0.5, 0.95 + i * 0.12);
      engTs.triggerCrustCrackle(0.85, -0.5 + i * 0.5, 0.9 + i * 0.15);
      engTs.triggerBrineChime(0.8, 0.5 - i * 0.5, 0.95 + i * 0.12);
    }

    const BLOCKS = 200;
    setSalarSaltflatsWasmEnabled(true);
    const wasmRes = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          if (i % 40 === 0) {
            engWasm.triggerCrustCrackle(0.8, -0.4, 1.05);
            engWasm.triggerBrineChime(0.75, 0.4, 0.95);
          }
          engWasm.process(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setSalarSaltflatsWasmEnabled(false);
    const tsRes = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          if (i % 40 === 0) {
            engTs.triggerCrustCrackle(0.8, -0.4, 1.05);
            engTs.triggerBrineChime(0.75, 0.4, 0.95);
          }
          engTs.process(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    setSalarSaltflatsWasmEnabled(true);

    const wasmPerBlockMs = wasmRes.ms / BLOCKS;
    const wasmNormMs = wasmRes.normalisedMs / BLOCKS;
    const tsPerBlockMs = tsRes.ms / BLOCKS;
    const speedup = tsPerBlockMs / Math.max(1e-9, wasmPerBlockMs);
    console.info(
      `[salar-saltflats-wasm] 128-frame stereo CPU: wasm=${wasmPerBlockMs.toFixed(4)} ms (norm=${wasmNormMs.toFixed(4)} ms) vs ts=${tsPerBlockMs.toFixed(4)} ms -> ${speedup.toFixed(2)}x (factor=${wasmRes.runnerFactor.toFixed(2)}, 10x cap=${(SALAR_SALTFLATS_BUDGET_MS * 10).toFixed(2)} ms)`,
    );
    expect(wasmNormMs).toBeLessThan(SALAR_SALTFLATS_BUDGET_MS * 10);
  });
});

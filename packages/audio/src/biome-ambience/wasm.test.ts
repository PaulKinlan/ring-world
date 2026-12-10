// Parity, fallback, binary-invariant, and Rule-9 CPU budget tests for the
// zero-import `biome-ambience` WebAssembly DSP kernel (`Refs #736, #2219`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BiomeAmbienceEngine } from './engine.ts';
import type { BiomeAmbienceSample } from './types.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import { BIOME_AMBIENCE_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  BIOME_AMBIENCE_WASM_MAX_BYTES,
  createBiomeAmbienceKernel,
  decodeBiomeAmbienceBase64,
  isBiomeAmbienceWasmAvailable,
  resetBiomeAmbienceWasmCacheForTest,
  setForceBiomeAmbienceTsFallback,
} from './wasm/runtime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(here, 'wasm', 'biome-ambience-kernel.wasm');
const watPath = join(here, 'wasm', 'biome-ambience-kernel.wat');
const buildScriptPath = join(here, 'wasm', 'build.ts');

describe('biome-ambience WASM kernel — binary invariants, parity, fallback & Rule-9 budget', () => {
  afterEach(() => {
    setForceBiomeAmbienceTsFallback(false);
    resetBiomeAmbienceWasmCacheForTest();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('satisfies <= 4,096 B, 0 imports, static 1-page memory (0 memory.grow), pure-JS base64, and build.ts --check', () => {
    const rawWasm = new Uint8Array(readFileSync(wasmPath));
    const decoded = decodeBiomeAmbienceBase64(BIOME_AMBIENCE_KERNEL_WASM_B64);

    expect(rawWasm.byteLength).toBeGreaterThan(0);
    expect(rawWasm.byteLength).toBeLessThanOrEqual(BIOME_AMBIENCE_WASM_MAX_BYTES);
    expect(decoded.byteLength).toBe(rawWasm.byteLength);
    expect(Array.from(decoded)).toEqual(Array.from(rawWasm));

    expect(WebAssembly.validate(decoded)).toBe(true);
    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('renderBlock');

    const watCode = readFileSync(watPath, 'utf8').replace(/;;.*$/gm, '');
    expect(watCode).not.toContain('memory.grow');

    // Pure-JS B64 decoder rejects invalid / truncated / non-ASCII inputs cleanly.
    expect(decodeBiomeAmbienceBase64('').byteLength).toBe(0);
    expect(decodeBiomeAmbienceBase64('A').byteLength).toBe(0);
    expect(decodeBiomeAmbienceBase64('!!!!').byteLength).toBe(0);
    expect(decodeBiomeAmbienceBase64('éééé').byteLength).toBe(0);

    // Static 1-page memory (65,536 B) and clamped count guards (0, -8, 20,000).
    const kernel = createBiomeAmbienceKernel();
    expect(kernel.usesWasm).toBe(true);
    expect(kernel.mem.byteLength).toBe(65_536);
    expect(() => kernel.renderBlock?.(0, 1, 1)).not.toThrow();
    expect(() => kernel.renderBlock?.(-8, 1, 1)).not.toThrow();
    expect(() => kernel.renderBlock?.(20_000, 1, 1)).not.toThrow();

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildScriptPath, '--check'], { stdio: 'pipe' });
    }
  });

  it('matches pure-TS DSP within <= 1e-6 Float32 across 44.1/48/96 kHz, all 5 layers, chirps, mono, reducedMotion, vacuum, non-128 & >4096 blocks, mid-stream toggle, and dual engines', () => {
    const richSample: Partial<BiomeAmbienceSample> = {
      seed: 42,
      altitudeM: 12,
      groundH: 4,
      windSpeedMps: 6,
      forestDensity: 1.0,
      oceanFraction: 0.75,
      daylight: 0.35,
      airDensity: 1.0,
      ends: 'caps',
      radiusM: 3_200,
      inOptionBWindow: false,
      gain: 0.9,
      monoAudio: false,
      reducedMotion: false,
    };

    // 1. Sample-rate sweep (44.1 / 48 / 96 kHz) with all 5 layers + stochastic chirps active.
    for (const sr of [44_100, 48_000, 96_000] as const) {
      setForceBiomeAmbienceTsFallback(false);
      const wasmEng = new BiomeAmbienceEngine(sr, richSample);
      expect(wasmEng.usesWasm).toBe(true);

      setForceBiomeAmbienceTsFallback(true);
      const tsEng = new BiomeAmbienceEngine(sr, richSample);
      expect(tsEng.usesWasm).toBe(false);
      setForceBiomeAmbienceTsFallback(false);

      const wL = new Float32Array(128);
      const wR = new Float32Array(128);
      const tL = new Float32Array(128);
      const tR = new Float32Array(128);

      let maxDiff = 0;
      let sawChirp = false;
      for (let b = 0; b < 1_400; b++) {
        // Exercise live parameter patches: ~2.6s dawn chirps + twilight crickets, alpine+axial hum, mono+reducedMotion, Option B window, then airless decay.
        if (b === 1_000) {
          wasmEng.setSample({ daylight: 0.14, windSpeedMps: 14, altitudeM: 1_800, groundH: 1_500 });
          tsEng.setSample({ daylight: 0.14, windSpeedMps: 14, altitudeM: 1_800, groundH: 1_500 });
        } else if (b === 1_100) {
          wasmEng.setSample({ altitudeM: 12, groundH: 4, monoAudio: true, reducedMotion: true });
          tsEng.setSample({ altitudeM: 12, groundH: 4, monoAudio: true, reducedMotion: true });
        } else if (b === 1_180) {
          wasmEng.setSample({ monoAudio: false, reducedMotion: false, inOptionBWindow: true });
          tsEng.setSample({ monoAudio: false, reducedMotion: false, inOptionBWindow: true });
        } else if (b === 1_260) {
          wasmEng.setSample({ inOptionBWindow: false, airDensity: 0.01 });
          tsEng.setSample({ inOptionBWindow: false, airDensity: 0.01 });
        }

        wasmEng.processBlock(wL, wR);
        setForceBiomeAmbienceTsFallback(true);
        tsEng.processBlock(tL, tR);
        setForceBiomeAmbienceTsFallback(false);

        const wChirps = wasmEng.getStats().activeChirps;
        const tChirps = tsEng.getStats().activeChirps;
        expect(wChirps).toBe(tChirps);
        if (wChirps > 0) sawChirp = true;
        for (let i = 0; i < 128; i++) {
          const dL = Math.abs((wL[i] ?? 0) - (tL[i] ?? 0));
          const dR = Math.abs((wR[i] ?? 0) - (tR[i] ?? 0));
          if (dL > maxDiff) maxDiff = dL;
          if (dR > maxDiff) maxDiff = dR;
          expect(Number.isFinite(wL[i])).toBe(true);
          expect(Number.isFinite(wR[i])).toBe(true);
        }
      }
      expect(maxDiff).toBeLessThanOrEqual(1e-6);
      if (sr === 48_000) expect(sawChirp).toBe(true);
      expect(Math.abs(wasmEng.getStats().peakAbs - tsEng.getStats().peakAbs)).toBeLessThanOrEqual(
        1e-6,
      );
    }

    // 2. Mixed non-128 & > 4,096 chunk sizes + mid-stream WASM <-> TS toggle.
    const wasmChunk = new BiomeAmbienceEngine(48_000, richSample);
    setForceBiomeAmbienceTsFallback(true);
    const tsChunk = new BiomeAmbienceEngine(48_000, richSample);
    setForceBiomeAmbienceTsFallback(false);

    let chunkMaxDiff = 0;
    for (const [idx, len] of [1, 7, 127, 128, 193, 513, 4096, 5000, 128].entries()) {
      const wL = new Float32Array(len);
      const wR = new Float32Array(len);
      const tL = new Float32Array(len);
      const tR = new Float32Array(len);

      // Toggle wasmChunk mid-stream to pure-TS on idx === 4, then back to WASM on idx === 5.
      setForceBiomeAmbienceTsFallback(idx === 4);
      wasmChunk.processBlock(wL, wR);
      setForceBiomeAmbienceTsFallback(true);
      tsChunk.processBlock(tL, tR);
      setForceBiomeAmbienceTsFallback(false);

      for (let i = 0; i < len; i++) {
        const dL = Math.abs((wL[i] ?? 0) - (tL[i] ?? 0));
        const dR = Math.abs((wR[i] ?? 0) - (tR[i] ?? 0));
        if (dL > chunkMaxDiff) chunkMaxDiff = dL;
        if (dR > chunkMaxDiff) chunkMaxDiff = dR;
      }
    }
    expect(chunkMaxDiff).toBeLessThanOrEqual(1e-6);

    // 3. Dual independent WASM engine instances maintain completely isolated linear memories.
    const engA = new BiomeAmbienceEngine(48_000, { ...richSample, seed: 101 });
    const engB = new BiomeAmbienceEngine(48_000, { ...richSample, seed: 202, airDensity: 0.0 });
    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    for (let i = 0; i < 10; i++) {
      engA.processBlock(aL, aR);
      engB.processBlock(bL, bR);
    }
    expect(engA.getStats().peakAbs).toBeGreaterThan(0.01);
    expect(engB.getStats().peakAbs).toBe(0);
  });

  it('falls back transparently to pure TypeScript when WebAssembly is unavailable or compilation throws', () => {
    vi.stubGlobal('WebAssembly', undefined);
    resetBiomeAmbienceWasmCacheForTest();
    expect(isBiomeAmbienceWasmAvailable()).toBe(false);
    const engNoWasm = new BiomeAmbienceEngine(48_000, {
      altitudeM: 10,
      groundH: 4,
      oceanFraction: 0.7,
      windSpeedMps: 12,
      airDensity: 1,
    });
    expect(engNoWasm.usesWasm).toBe(false);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    engNoWasm.processBlock(outL, outR);
    expect(engNoWasm.getStats().peakAbs).toBeGreaterThan(0);

    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('CSP disallow wasm');
      },
      Instance: () => {
        throw new Error('CSP disallow wasm');
      },
    });
    resetBiomeAmbienceWasmCacheForTest();
    expect(isBiomeAmbienceWasmAvailable()).toBe(false);
    const engThrow = new BiomeAmbienceEngine(48_000, {
      altitudeM: 10,
      groundH: 4,
      oceanFraction: 0.7,
      windSpeedMps: 12,
      airDensity: 1,
    });
    expect(engThrow.usesWasm).toBe(false);
    engThrow.processBlock(outL, outR);
    expect(engThrow.getStats().peakAbs).toBeGreaterThan(0);
  });

  it('meets Rule-9 CPU budget (0.25 ms real / 2.5 ms 10x CI cap) with all 5 biome layers active', async () => {
    const sample: Partial<BiomeAmbienceSample> = {
      seed: 0xbeef2026,
      altitudeM: 14,
      groundH: 4,
      windSpeedMps: 15,
      forestDensity: 0.9,
      oceanFraction: 0.7,
      daylight: 0.16,
      airDensity: 1.0,
      ends: 'caps',
      radiusM: 3_200,
      inOptionBWindow: false,
      gain: 0.9,
    };

    const wasmEng = new BiomeAmbienceEngine(48_000, sample);
    expect(wasmEng.usesWasm).toBe(true);
    setForceBiomeAmbienceTsFallback(true);
    const tsEng = new BiomeAmbienceEngine(48_000, sample);
    setForceBiomeAmbienceTsFallback(false);

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 64;

    const wasmMeas = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) wasmEng.processBlock(outL, outR);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceBiomeAmbienceTsFallback(true);
    const tsMeas = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) tsEng.processBlock(outL, outR);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );
    setForceBiomeAmbienceTsFallback(false);

    const wasmNormMs = wasmMeas.normalisedMs / BLOCKS;
    const wasmUs = (wasmMeas.ms / BLOCKS) * 1_000;
    const tsUs = (tsMeas.ms / BLOCKS) * 1_000;

    console.info(
      `[audio biome-ambience-wasm] 128-frame all-5-layers: wasm=${wasmUs.toFixed(2)} us vs ts=${tsUs.toFixed(2)} us (${(tsUs / Math.max(0.01, wasmUs)).toFixed(2)}x), norm=${wasmNormMs.toFixed(5)} ms (budget=0.25 ms, 10x cap=2.5 ms)`,
    );
    expect(wasmNormMs).toBeLessThan(2.5);
  });
});

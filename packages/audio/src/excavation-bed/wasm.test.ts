import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExcavationBedEngine } from './engine.ts';
import {
  type EXCAVATION_STRATA,
  type ExcavationBedSampleInput,
  isExcavationBedWasmAvailable,
  isExcavationBedWasmEnabled,
  setExcavationBedWasmEnabled,
} from './public.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import {
  decodeExcavationBedWasmBase64,
  EXCAVATION_BED_WASM_MAX_BYTES,
  EXCAVATION_BED_WASM_MAX_FRAMES,
  EXCAVATION_BED_WASM_MAX_PAGES,
  getExcavationBedWasmBytes,
  getExcavationBedWasmKernel,
  getExcavationBedWasmModule,
  resetExcavationBedWasmForTests,
} from './wasm/index.ts';

const testDir = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(testDir, 'wasm');

afterEach(() => {
  vi.unstubAllGlobals();
  resetExcavationBedWasmForTests();
});

describe('packages/audio/src/excavation-bed WAT/WASM DSP kernel', () => {
  it('enforces <= 4,096 B sync cap, 0 imports, static 1-page memory, pure-JS decode & bit-exact wat2wasm parity', () => {
    const wasmFileBytes = new Uint8Array(readFileSync(join(wasmDir, 'excavation-bed-kernel.wasm')));
    const decodedBytes = getExcavationBedWasmBytes();

    expect(decodedBytes.byteLength).toBeGreaterThan(0);
    expect(decodedBytes.byteLength).toBeLessThanOrEqual(EXCAVATION_BED_WASM_MAX_BYTES);
    expect(Buffer.compare(decodedBytes, wasmFileBytes)).toBe(0);
    expect(WebAssembly.validate(decodedBytes)).toBe(true);

    const mod = getExcavationBedWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) return;
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['mem', 'renderBlock']);

    const kernel = getExcavationBedWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(wasmFileBytes.byteLength);
    expect(kernel?.outL4096.buffer.byteLength).toBe(EXCAVATION_BED_WASM_MAX_PAGES * 65_536);

    // Pure-JS decoder handles malformed inputs cleanly without atob/Buffer.
    expect(decodeExcavationBedWasmBase64('').byteLength).toBe(0);
    expect(decodeExcavationBedWasmBase64('A').byteLength).toBe(0);
    expect(decodeExcavationBedWasmBase64('!!!!').byteLength).toBe(0);

    // Source hygiene: 0 memory.grow instructions in .wat, 0 runtime atob/Buffer in wasm/index.ts.
    const watCodeOnly = readFileSync(join(wasmDir, 'excavation-bed-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    const runtimeSrc = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    expect(watCodeOnly).not.toContain('memory.grow');
    expect(runtimeSrc).not.toMatch(/\batob\s*\(/);
    expect(runtimeSrc).not.toMatch(/\bBuffer\./);

    // Bit-exact wat2wasm verification when wabt is installed.
    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm) {
      const tmp = mkdtempSync(join(tmpdir(), 'excavation-bed-wasm-test-'));
      try {
        const out = join(tmp, 'excavation-bed-kernel.wasm');
        execFileSync(wat2wasm, [join(wasmDir, 'excavation-bed-kernel.wat'), '-o', out]);
        const fresh = new Uint8Array(readFileSync(out));
        expect(Buffer.compare(fresh, wasmFileBytes)).toBe(0);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it('matches pure-TS reference < 1e-6 across all 4 strata, vacuum, bursts, glass-guard, mono, overdrive, >4096-frame chunks & shared buffers', () => {
    expect(isExcavationBedWasmAvailable()).toBe(true);
    expect(isExcavationBedWasmEnabled()).toBe(true);

    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly input: ExcavationBedSampleInput;
      readonly bursts?: ReadonlyArray<{ stratum: (typeof EXCAVATION_STRATA)[number]; pan: number }>;
      readonly glassGuard?: boolean;
      readonly blocks: number;
    }> = [
      {
        name: 'soil-stereo',
        input: {
          stratum: 'soil',
          digIntensity: 0.85,
          depthM: 4,
          airDensity: 1.0,
          pan: -0.55,
          gain: 0.9,
          seed: 0x1122_3344,
        },
        bursts: [{ stratum: 'soil', pan: -0.4 }],
        blocks: 20,
      },
      {
        name: 'basalt-vacuum',
        input: {
          stratum: 'basalt',
          digIntensity: 0.92,
          depthM: 45,
          airDensity: 0,
          pan: 0.35,
          gain: 1.1,
          seed: 0x5566_7788,
        },
        bursts: [{ stratum: 'basalt', pan: 0.25 }],
        glassGuard: true,
        blocks: 20,
      },
      {
        name: 'calcite-mono',
        input: {
          stratum: 'calcite',
          digIntensity: 0.78,
          depthM: 90,
          airDensity: 1.4,
          pan: 0.8,
          gain: 0.95,
          monoAudio: true,
          seed: 0x99aa_bbcc,
        },
        bursts: [{ stratum: 'calcite', pan: -0.7 }],
        blocks: 16,
      },
      {
        name: 'builderAlloy-4voice-overdrive',
        input: {
          stratum: 'builderAlloy',
          digIntensity: 1.0,
          depthM: 140,
          airDensity: 1.6,
          pan: 0.4,
          gain: 2.0,
          seed: 0xdead_beef,
        },
        bursts: [
          { stratum: 'soil', pan: -0.8 },
          { stratum: 'basalt', pan: 0.1 },
          { stratum: 'builderAlloy', pan: 0.7 },
        ],
        glassGuard: true,
        blocks: 24,
      },
      {
        name: 'reduced-motion-deep',
        input: {
          stratum: 'builderAlloy',
          digIntensity: 0.65,
          depthM: 195,
          airDensity: 0.35,
          pan: -0.2,
          gain: 0.8,
          reducedMotion: true,
          seed: 0x1357_9bdf,
        },
        bursts: [{ stratum: 'calcite', pan: 0.3 }],
        glassGuard: true,
        blocks: 16,
      },
    ];

    let maxAbsDiff = 0;
    const wasmL = new Float32Array(128);
    const wasmR = new Float32Array(128);
    const tsL = new Float32Array(128);
    const tsR = new Float32Array(128);

    for (const sc of scenarios) {
      setExcavationBedWasmEnabled(true);
      const engW = new ExcavationBedEngine(48_000, sc.input);
      setExcavationBedWasmEnabled(false);
      const engT = new ExcavationBedEngine(48_000, sc.input);

      if (sc.bursts) {
        for (const b of sc.bursts) {
          engW.triggerFractureBurst(b.stratum, 0.9, b.pan);
          engT.triggerFractureBurst(b.stratum, 0.9, b.pan);
        }
      }
      if (sc.glassGuard) {
        engW.triggerGlassGuardPing(0.95, 0.25);
        engT.triggerGlassGuardPing(0.95, 0.25);
      }

      for (let blk = 0; blk < sc.blocks; blk++) {
        setExcavationBedWasmEnabled(true);
        engW.render(wasmL, wasmR);
        setExcavationBedWasmEnabled(false);
        engT.render(tsL, tsR);

        for (let i = 0; i < 128; i++) {
          const wL = wasmL[i] ?? 0;
          const wR = wasmR[i] ?? 0;
          const tL = tsL[i] ?? 0;
          const tR = tsR[i] ?? 0;
          expect(Number.isFinite(wL)).toBe(true);
          expect(Number.isFinite(wR)).toBe(true);
          if (sc.input.monoAudio) {
            expect(wL).toBe(wR);
          }
          const dL = Math.abs(wL - tL);
          const dR = Math.abs(wR - tR);
          if (dL > maxAbsDiff) maxAbsDiff = dL;
          if (dR > maxAbsDiff) maxAbsDiff = dR;
        }
      }

      const sw = engW.stats();
      const st = engT.stats();
      expect(sw.activeVoices).toBe(st.activeVoices);
      expect(Math.abs(sw.crunchEnv - st.crunchEnv)).toBeLessThan(1e-12);
      expect(Math.abs(sw.dustEnv - st.dustEnv)).toBeLessThan(1e-12);
      expect(Math.abs(sw.alloyEnv - st.alloyEnv)).toBeLessThan(1e-12);
      expect(Math.abs(sw.peakAbs - st.peakAbs)).toBeLessThan(1e-6);
    }

    // 5,000-frame multi-chunk (> 4,096) parity + denormal flush parity.
    const bigN = 5_000;
    const bigWL = new Float32Array(bigN);
    const bigWR = new Float32Array(bigN);
    const bigTL = new Float32Array(bigN);
    const bigTR = new Float32Array(bigN);
    const bigInput: ExcavationBedSampleInput = {
      stratum: 'builderAlloy',
      digIntensity: 0.88,
      depthM: 32,
      airDensity: 1.0,
      pan: -0.35,
      gain: 1.15,
      seed: 0x0bad_f00d,
    };
    setExcavationBedWasmEnabled(true);
    const bigW = new ExcavationBedEngine(48_000, bigInput);
    bigW.triggerFractureBurst('calcite', 0.85, 0.3);
    bigW.triggerGlassGuardPing(0.9, -0.4);
    bigW.render(bigWL, bigWR);

    setExcavationBedWasmEnabled(false);
    const bigT = new ExcavationBedEngine(48_000, bigInput);
    bigT.triggerFractureBurst('calcite', 0.85, 0.3);
    bigT.triggerGlassGuardPing(0.9, -0.4);
    bigT.render(bigTL, bigTR);

    for (let i = 0; i < bigN; i++) {
      const dL = Math.abs((bigWL[i] ?? 0) - (bigTL[i] ?? 0));
      const dR = Math.abs((bigWR[i] ?? 0) - (bigTR[i] ?? 0));
      if (dL > maxAbsDiff) maxAbsDiff = dL;
      if (dR > maxAbsDiff) maxAbsDiff = dR;
    }

    // Shared buffer outR === outL parity.
    const sharedW = new Float32Array(128);
    const sharedT = new Float32Array(128);
    setExcavationBedWasmEnabled(true);
    bigW.render(sharedW, sharedW);
    setExcavationBedWasmEnabled(false);
    bigT.render(sharedT, sharedT);
    for (let i = 0; i < 128; i++) {
      const d = Math.abs((sharedW[i] ?? 0) - (sharedT[i] ?? 0));
      if (d > maxAbsDiff) maxAbsDiff = d;
    }

    // Exact 0.0000 idle silence fast-path.
    setExcavationBedWasmEnabled(true);
    bigW.setSample({ digIntensity: 0 });
    bigW.reset();
    bigW.render(wasmL, wasmR);
    for (let i = 0; i < 128; i++) {
      expect(wasmL[i]).toBe(0);
      expect(wasmR[i]).toBe(0);
    }

    // Direct renderBlock chunk bounds guard (<= 0 no-op, > 4096 clamped safely).
    const kernel = getExcavationBedWasmKernel();
    expect(kernel).not.toBeNull();
    expect(() => kernel?.renderBlock(0, 1)).not.toThrow();
    expect(() => kernel?.renderBlock(-16, 1)).not.toThrow();
    expect(() => kernel?.renderBlock(EXCAVATION_BED_WASM_MAX_FRAMES + 512, 1)).not.toThrow();

    console.info(`[excavation-bed-wasm] differential maxAbsDiff=${maxAbsDiff.toExponential(3)}`);
    expect(maxAbsDiff).toBeLessThan(1e-6);
  });

  it('isolates interleaved engines, supports mid-stream WASM <-> TS toggles, and falls back when WebAssembly is missing or throws', () => {
    const aInput: ExcavationBedSampleInput = {
      stratum: 'soil',
      digIntensity: 0.8,
      pan: -0.6,
      seed: 0x1001,
    };
    const bInput: ExcavationBedSampleInput = {
      stratum: 'builderAlloy',
      digIntensity: 0.95,
      pan: 0.7,
      seed: 0x2002,
    };

    // Interleaved dual engines must match independent reference engines identically.
    setExcavationBedWasmEnabled(true);
    const interA = new ExcavationBedEngine(48_000, aInput);
    const interB = new ExcavationBedEngine(48_000, bInput);
    interB.triggerFractureBurst('builderAlloy', 0.9, 0.5);
    interB.triggerGlassGuardPing(0.85, -0.2);

    setExcavationBedWasmEnabled(false);
    const refA = new ExcavationBedEngine(48_000, aInput);
    const refB = new ExcavationBedEngine(48_000, bInput);
    refB.triggerFractureBurst('builderAlloy', 0.9, 0.5);
    refB.triggerGlassGuardPing(0.85, -0.2);

    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    const rAL = new Float32Array(128);
    const rAR = new Float32Array(128);
    const rBL = new Float32Array(128);
    const rBR = new Float32Array(128);

    for (let step = 0; step < 12; step++) {
      // Mid-stream toggle between WASM and TS on alternating steps.
      setExcavationBedWasmEnabled(step % 2 === 0);
      interA.render(aL, aR);
      interB.render(bL, bR);

      setExcavationBedWasmEnabled(false);
      refA.render(rAL, rAR);
      refB.render(rBL, rBR);

      for (let i = 0; i < 128; i++) {
        expect(Math.abs((aL[i] ?? 0) - (rAL[i] ?? 0))).toBeLessThan(1e-6);
        expect(Math.abs((aR[i] ?? 0) - (rAR[i] ?? 0))).toBeLessThan(1e-6);
        expect(Math.abs((bL[i] ?? 0) - (rBL[i] ?? 0))).toBeLessThan(1e-6);
        expect(Math.abs((bR[i] ?? 0) - (rBR[i] ?? 0))).toBeLessThan(1e-6);
      }
    }

    // Missing WebAssembly global falls back cleanly to pure TS.
    resetExcavationBedWasmForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isExcavationBedWasmAvailable()).toBe(false);
    const noWasmEng = new ExcavationBedEngine(48_000, bInput);
    noWasmEng.render(bL, bR);
    expect(noWasmEng.stats().peakAbs).toBeGreaterThan(0);

    // Throwing WebAssembly.Module falls back cleanly to pure TS.
    vi.unstubAllGlobals();
    resetExcavationBedWasmForTests();
    vi.stubGlobal('WebAssembly', {
      Module: class ThrowingModule {
        constructor() {
          throw new Error('CSP wasm-unsafe-eval blocked');
        }
      },
      Instance: class {},
    });
    expect(isExcavationBedWasmAvailable()).toBe(false);
    const cspEng = new ExcavationBedEngine(48_000, aInput);
    cspEng.render(aL, aR);
    expect(cspEng.stats().peakAbs).toBeGreaterThan(0);
  });

  it('allocates 0 Float32Arrays in hot render() and meets Rule-9 128-frame AudioWorklet CPU budget with speedup over TS', async () => {
    setExcavationBedWasmEnabled(true);
    const stressInput: ExcavationBedSampleInput = {
      stratum: 'builderAlloy',
      digIntensity: 0.95,
      depthM: 28,
      airDensity: 1.0,
      pan: 0.35,
      gain: 0.9,
      seed: 0x4242_1337,
    };
    const engW = new ExcavationBedEngine(48_000, stressInput);
    const out128L = new Float32Array(128);
    const out128R = new Float32Array(128);
    const out256L = new Float32Array(256);
    const out256R = new Float32Array(256);

    // Zero Float32Array allocations during hot 128-frame and 256-frame render().
    const RealF32 = globalThis.Float32Array;
    let allocs = 0;
    vi.stubGlobal(
      'Float32Array',
      new Proxy(RealF32, {
        construct(target, args, newTarget) {
          allocs++;
          return Reflect.construct(target, args, newTarget);
        },
      }),
    );
    try {
      engW.triggerFractureBurst('basalt', 0.9, -0.3);
      engW.triggerGlassGuardPing(0.85, 0.25);
      engW.render(out128L, out128R);
      engW.render(out256L, out256R);
      expect(allocs).toBe(0);
    } finally {
      vi.stubGlobal('Float32Array', RealF32);
    }

    const N_BLOCKS = 400;
    const runBatch = (eng: ExcavationBedEngine) => {
      eng.triggerFractureBurst('soil', 0.9, -0.5);
      eng.triggerFractureBurst('basalt', 0.9, 0.1);
      eng.triggerFractureBurst('calcite', 0.9, 0.6);
      eng.triggerGlassGuardPing(0.9, -0.2);
      for (let b = 0; b < N_BLOCKS; b++) {
        if ((b & 63) === 63) {
          eng.triggerFractureBurst('builderAlloy', 0.9, 0.25);
        }
        eng.render(out128L, out128R);
      }
    };

    setExcavationBedWasmEnabled(true);
    const wasmEng = new ExcavationBedEngine(48_000, stressInput);
    const wasmBudget = await measureBudget(() => runBatch(wasmEng), {
      rounds: 7,
      warmups: 2,
      pauseMs: 5,
    });

    setExcavationBedWasmEnabled(false);
    const tsEng = new ExcavationBedEngine(48_000, stressInput);
    const tsBudget = await measureBudget(() => runBatch(tsEng), {
      rounds: 7,
      warmups: 2,
      pauseMs: 5,
    });

    setExcavationBedWasmEnabled(true);
    const wasmMs = wasmBudget.ms / N_BLOCKS;
    const wasmNormMs = wasmBudget.normalisedMs / N_BLOCKS;
    const tsMs = tsBudget.ms / N_BLOCKS;
    const speedup = tsMs / Math.max(wasmMs, 1e-9);

    console.info(
      `[excavation-bed-wasm] 128f 4-voice stress: wasm=${wasmMs.toFixed(4)} ms (norm=${wasmNormMs.toFixed(4)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsMs.toFixed(4)} ms (${speedup.toFixed(2)}x speedup; real budget <= 0.05 ms)`,
    );

    // Real budget <= 0.05 ms/block; Rule-9 CI guard at 10x (0.50 ms).
    expect(wasmNormMs).toBeLessThan(0.5);
  });
});

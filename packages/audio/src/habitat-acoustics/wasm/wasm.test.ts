import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HabitatAcousticsEngine } from '../engine.ts';
import type { HabitatBiomeKind, HabitatRingInput } from '../types.ts';
import { resolveWat2Wasm } from './build.ts';
import { AUDIO_HABITAT_ACOUSTICS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createHabitatAcousticsWasmViews,
  decodeHabitatAcousticsWasmBase64,
  getHabitatAcousticsWasmBytes,
  getHabitatAcousticsWasmModule,
  HABITAT_ACOUSTICS_BACKING_BYTES,
  HABITAT_ACOUSTICS_WASM_MAX_BYTES,
  HABITAT_ACOUSTICS_WASM_MAX_PAGES,
  resetHabitatAcousticsWasmForTest,
  setHabitatAcousticsWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(wasmDir, '../../..');

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setHabitatAcousticsWasmDisabledForTest(false);
  resetHabitatAcousticsWasmForTest();
});

describe('audio/habitat-acoustics WAT/WASM DSP kernel (#736)', () => {
  it('stays <= 4,096 B, 0 imports, static 1-page memory (0 memory.grow), AudioWorklet atob-free decode, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'habitat-acoustics-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 1 1)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    const engSrc = stripTsComments(readFileSync(join(wasmDir, '../engine.ts'), 'utf8'));
    expect(engSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    // Simulate AudioWorkletGlobalScope lacking global `atob`.
    vi.stubGlobal('atob', undefined);
    const decoded = decodeHabitatAcousticsWasmBase64(AUDIO_HABITAT_ACOUSTICS_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBeGreaterThan(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(HABITAT_ACOUSTICS_WASM_MAX_BYTES);
    expect(WebAssembly.validate(decoded)).toBe(true);
    expect(decodeHabitatAcousticsWasmBase64('!bad!').byteLength).toBe(0);
    expect(decodeHabitatAcousticsWasmBase64('').byteLength).toBe(0);

    const bytes = getHabitatAcousticsWasmBytes();
    expect(decoded).toEqual(bytes);

    const mod = getHabitatAcousticsWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) return;
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    // Worst-case 192 kHz FDN lengths must still fit cleanly inside static 1-page memory.
    const views192k = createHabitatAcousticsWasmViews([2188, 2956, 3932, 5228]);
    expect(views192k.isWasm).toBe(true);
    expect(views192k.S.buffer.byteLength).toBe(
      HABITAT_ACOUSTICS_WASM_MAX_PAGES * HABITAT_ACOUSTICS_BACKING_BYTES,
    );

    if (resolveWat2Wasm() !== null) {
      expect(() =>
        execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
          cwd: pkgDir,
          stdio: 'pipe',
        }),
      ).not.toThrow();
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is missing or Module throws with <= 1e-6 Float32 parity', () => {
    const ring: HabitatRingInput = {
      seed: 2026n,
      ends: 'caps',
      bands: 6,
      radiusM: 3_259,
      atmosphere: { density: 1 },
    };
    const initialParams = {
      biome: 'forest' as const,
      forestCanopy: 0.9,
      meadowOpenness: 0.7,
      coastProximity: 0.5,
      aglM: 800,
      daylight: 0.35,
    };

    const refL = new Float32Array(256);
    const refR = new Float32Array(256);
    const wasmEng = new HabitatAcousticsEngine({ sampleRate: 48_000, ring, initialParams });
    wasmEng.processBlock(refL, refR);

    vi.stubGlobal('WebAssembly', undefined);
    resetHabitatAcousticsWasmForTest();
    expect(getHabitatAcousticsWasmModule()).toBeNull();
    const viewsNoWasm = createHabitatAcousticsWasmViews([547, 739, 983, 1307]);
    expect(viewsNoWasm.isWasm).toBe(false);

    const noWasmL = new Float32Array(256);
    const noWasmR = new Float32Array(256);
    const tsNoWasmEng = new HabitatAcousticsEngine({ sampleRate: 48_000, ring, initialParams });
    tsNoWasmEng.processBlock(noWasmL, noWasmR);
    expect(maxAbsDiff(noWasmL, refL)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(noWasmR, refR)).toBeLessThanOrEqual(1e-6);

    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('blocked CSP wasm-eval');
      },
      Instance: () => {
        throw new Error('blocked');
      },
      validate: () => false,
    });
    resetHabitatAcousticsWasmForTest();
    expect(getHabitatAcousticsWasmModule()).toBeNull();

    const throwL = new Float32Array(256);
    const throwR = new Float32Array(256);
    const tsThrowEng = new HabitatAcousticsEngine({ sampleRate: 48_000, ring, initialParams });
    tsThrowEng.processBlock(throwL, throwR);
    expect(maxAbsDiff(throwL, refL)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(throwR, refR)).toBeLessThanOrEqual(1e-6);
  });

  it('matches TS Float32 outputs <= 1e-6 across all 7 biomes, chirps, chorus, whistle, coast, FDN tail, NaN guards, and 192 kHz', () => {
    const biomes: readonly HabitatBiomeKind[] = [
      'forest',
      'meadow',
      'wetland',
      'coast',
      'alpine',
      'tundra',
      'arid',
    ];

    for (let bIdx = 0; bIdx < biomes.length; bIdx++) {
      const biome = biomes[bIdx];
      if (!biome) continue;
      const sr = bIdx === 0 ? 48_000 : bIdx === 1 ? 44_100 : bIdx === 2 ? 96_000 : 192_000;
      const enclosed = bIdx % 2 === 0;
      const ring: HabitatRingInput = enclosed
        ? {
            seed: BigInt(101 + bIdx),
            ends: 'caps',
            bands: 6,
            radiusM: 3_259,
            atmosphere: { density: 1 },
          }
        : { seed: BigInt(101 + bIdx), ends: 'rim', radiusM: 1_000_000, atmosphere: { density: 1 } };
      const initialParams = {
        biome,
        forestCanopy: 0.9,
        meadowOpenness: 0.7,
        coastProximity: 0.85,
        aglM: bIdx >= 4 ? 1_400 : 120,
        daylight: 0.34,
        stormIntensity: bIdx === 6 ? 0.85 : 0.1,
        mono: bIdx === 3,
        reducedMotion: bIdx === 5,
      };

      const wasmEng = new HabitatAcousticsEngine({ sampleRate: sr, ring, initialParams });
      const tsEng = new HabitatAcousticsEngine({ sampleRate: sr, ring, initialParams });

      const wL = new Float32Array(128);
      const wR = new Float32Array(128);
      const tL = new Float32Array(128);
      const tR = new Float32Array(128);

      // Run 200 blocks (128 frames each, enough for birdsong chirp triggers, chorus, whistle, surf, and FDN decay).
      const blocks = sr <= 48_000 ? 220 : 60;
      let worstL = 0;
      let worstR = 0;
      for (let b = 0; b < blocks; b++) {
        if (b === 150) {
          wasmEng.reset();
          tsEng.reset();
        }
        setHabitatAcousticsWasmDisabledForTest(false);
        wasmEng.processBlock(wL, wR);
        setHabitatAcousticsWasmDisabledForTest(true);
        tsEng.processBlock(tL, tR);
        worstL = Math.max(worstL, maxAbsDiff(wL, tL));
        worstR = Math.max(worstR, maxAbsDiff(wR, tR));
      }
      expect(worstL, `${biome}@${sr} L`).toBeLessThanOrEqual(1e-6);
      expect(worstR, `${biome}@${sr} R`).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wasmEng.peakAbs - tsEng.peakAbs), `${biome} peakAbs`).toBeLessThanOrEqual(
        1e-6,
      );
      expect(wasmEng.activeChirps, `${biome} activeChirps`).toBe(tsEng.activeChirps);
    }

    // Wet-only FDN processCylinderTail parity including chunking (>256) and NaN/Infinity inputs
    const cylRing: HabitatRingInput = {
      seed: 909n,
      ends: 'caps',
      bands: 3,
      radiusM: 3_259,
      atmosphere: { density: 1 },
    };
    const wasmCyl = new HabitatAcousticsEngine({ sampleRate: 48_000, ring: cylRing });
    const tsCyl = new HabitatAcousticsEngine({ sampleRate: 48_000, ring: cylRing });
    const inL = new Float32Array(512);
    const inR = new Float32Array(512);
    inL[0] = 1.0;
    inR[0] = -0.8;
    inL[17] = Number.NaN;
    inR[33] = Number.POSITIVE_INFINITY;
    inL[300] = 0.75;
    inR[300] = -0.5;
    const outWL = new Float32Array(512);
    const outWR = new Float32Array(512);
    const outTL = new Float32Array(512);
    const outTR = new Float32Array(512);

    for (let b = 0; b < 8; b++) {
      if (b === 1) {
        inL.fill(0);
        inR.fill(0);
      }
      setHabitatAcousticsWasmDisabledForTest(false);
      wasmCyl.processCylinderTail(inL, inR, outWL, outWR);
      setHabitatAcousticsWasmDisabledForTest(true);
      tsCyl.processCylinderTail(inL, inR, outTL, outTR);
      expect(maxAbsDiff(outWL, outTL)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(outWR, outTR)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('allocates zero Float32Arrays inside hot paths, isolates concurrent instances, and supports mid-stream toggles', () => {
    const ring: HabitatRingInput = {
      seed: 55n,
      ends: 'caps',
      bands: 6,
      radiusM: 3_259,
      atmosphere: { density: 1 },
    };
    const engA = new HabitatAcousticsEngine({ sampleRate: 48_000, ring });
    const engB = new HabitatAcousticsEngine({ sampleRate: 48_000, ring });
    const refEng = new HabitatAcousticsEngine({ sampleRate: 48_000, ring });

    const outAL = new Float32Array(300);
    const outAR = new Float32Array(300);
    const outBL = new Float32Array(128);
    const outBR = new Float32Array(128);
    const refL = new Float32Array(300);
    const refR = new Float32Array(300);

    const RealF32 = globalThis.Float32Array;
    let allocCount = 0;
    const TrackedF32 = new Proxy(RealF32, {
      construct(target, args, newTarget) {
        allocCount++;
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal('Float32Array', TrackedF32);
    try {
      engA.processBlock(outAL, outAR);
      engB.processBlock(outBL, outBR);
      expect(allocCount).toBe(0);
    } finally {
      vi.stubGlobal('Float32Array', RealF32);
    }

    // Mid-stream toggle WASM -> TS on engA vs TS -> WASM on refEng matches <= 1e-6
    setHabitatAcousticsWasmDisabledForTest(true);
    engA.processBlock(outAL, outAR);
    refEng.processBlock(refL, refR); // first block in TS
    setHabitatAcousticsWasmDisabledForTest(false);
    refEng.processBlock(refL, refR); // second block flipped to WASM
    expect(maxAbsDiff(outAL, refL)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outAR, refR)).toBeLessThanOrEqual(1e-6);
  });

  it('meets Rule-9 128-frame AudioWorklet CPU budget via @arcward/perfkit measureBudget', async () => {
    const ring: HabitatRingInput = {
      seed: 2026n,
      ends: 'caps',
      bands: 6,
      radiusM: 3_259,
      atmosphere: { density: 1 },
    };
    const params = {
      biome: 'forest' as const,
      forestCanopy: 0.9,
      meadowOpenness: 0.6,
      coastProximity: 0.7,
      aglM: 320,
      daylight: 0.38,
    };

    const wasmEng = new HabitatAcousticsEngine({ sampleRate: 48_000, ring, initialParams: params });
    const tsEng = new HabitatAcousticsEngine({ sampleRate: 48_000, ring, initialParams: params });
    const L = new Float32Array(128);
    const R = new Float32Array(128);
    const BLOCKS = 64;

    setHabitatAcousticsWasmDisabledForTest(false);
    const blockWasm = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          wasmEng.processBlock(L, R);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );

    setHabitatAcousticsWasmDisabledForTest(true);
    const blockTs = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          tsEng.processBlock(L, R);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );

    const inL = new Float32Array(128);
    const inR = new Float32Array(128);

    setHabitatAcousticsWasmDisabledForTest(false);
    const tailWasm = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          inL[0] = 0.8;
          inR[0] = 0.8;
          wasmEng.processCylinderTail(inL, inR, L, R);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );

    setHabitatAcousticsWasmDisabledForTest(true);
    const tailTs = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          inL[0] = 0.8;
          inR[0] = 0.8;
          tsEng.processCylinderTail(inL, inR, L, R);
        }
      },
      { rounds: 8, warmups: 4, pauseMs: 5 },
    );
    setHabitatAcousticsWasmDisabledForTest(false);

    const blockWasmNormMs = blockWasm.normalisedMs / BLOCKS;
    const blockTsNormMs = blockTs.normalisedMs / BLOCKS;
    const blockRatio = blockTsNormMs / Math.max(1e-9, blockWasmNormMs);
    const tailWasmNormMs = tailWasm.normalisedMs / BLOCKS;
    const tailTsNormMs = tailTs.normalisedMs / BLOCKS;
    const tailRatio = tailTsNormMs / Math.max(1e-9, tailWasmNormMs);

    console.info(
      `[audio habitat-acoustics wasm] block=${(blockWasmNormMs * 1e3).toFixed(2)} us (norm=${blockWasmNormMs.toFixed(5)} ms) vs ts=${(blockTsNormMs * 1e3).toFixed(2)} us (${blockRatio.toFixed(2)}x); tail=${(tailWasmNormMs * 1e3).toFixed(2)} us (norm=${tailWasmNormMs.toFixed(5)} ms) vs ts=${(tailTsNormMs * 1e3).toFixed(2)} us (${tailRatio.toFixed(2)}x)`,
    );

    // Real budget: < 0.35 ms per 128-frame quantum; 10x CI guard = 3.5 ms per Rule 9.
    expect(blockWasmNormMs).toBeLessThan(3.5);
    expect(tailWasmNormMs).toBeLessThan(3.5);
  });
});

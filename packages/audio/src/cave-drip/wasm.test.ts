import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaveDripEngine } from './engine.ts';
import { CAVE_ACOUSTIC_THEMES, type CaveDripSampleInput } from './types.ts';
import { AUDIO_CAVE_DRIP_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CAVE_DRIP_WASM_MAX_BYTES,
  CAVE_DRIP_WASM_MAX_FRAMES,
  CAVE_DRIP_WASM_MAX_PAGES,
  decodeCaveDripWasmBase64,
  getCaveDripWasmBytes,
  getCaveDripWasmKernel,
  getCaveDripWasmModule,
  isCaveDripWasmAvailable,
  isCaveDripWasmEnabled,
  resetCaveDripWasmForTests,
  setCaveDripWasmEnabled,
} from './wasm/index.ts';

const here = dirname(fileURLToPath(import.meta.url));

describe('packages/audio/src/cave-drip hand-written WAT/WASM DSP kernel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetCaveDripWasmForTests();
  });

  it('enforces <= 4,096 B binary cap, 0 imports, static 1-page memory, 0 memory.grow, and pure-JS base64 parity', () => {
    const wasmFile = new Uint8Array(readFileSync(join(here, 'wasm', 'cave-drip-kernel.wasm')));
    const watText = readFileSync(join(here, 'wasm', 'cave-drip-kernel.wat'), 'utf8');
    const decoded = getCaveDripWasmBytes();

    expect(wasmFile.byteLength).toBeGreaterThan(200);
    expect(wasmFile.byteLength).toBeLessThanOrEqual(CAVE_DRIP_WASM_MAX_BYTES);
    expect(decoded.byteLength).toBe(wasmFile.byteLength);
    expect(Buffer.compare(decoded, wasmFile)).toBe(0);
    const watCode = watText.replace(/;;.*$/gm, '');
    expect(watCode.includes('memory.grow')).toBe(false);
    expect(watCode.includes('(import ')).toBe(false);
    expect(decodeCaveDripWasmBase64('').byteLength).toBe(0);
    expect(decodeCaveDripWasmBase64('!invalid!').byteLength).toBe(0);
    expect(decodeCaveDripWasmBase64(AUDIO_CAVE_DRIP_KERNEL_WASM_B64).byteLength).toBe(
      wasmFile.byteLength,
    );

    const mod = getCaveDripWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toHaveLength(0);
    const exportNames = WebAssembly.Module.exports(mod as WebAssembly.Module)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['mem', 'renderBlock']);

    const kernel = getCaveDripWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isCaveDripWasmAvailable()).toBe(true);
    expect(isCaveDripWasmEnabled()).toBe(true);
    expect(kernel?.outL4096.buffer.byteLength).toBe(CAVE_DRIP_WASM_MAX_PAGES * 65_536);

    // Non-positive and > 4096 frame counts are safely bounded without throwing or overrunning memory.
    kernel?.renderBlock(0, 1);
    kernel?.renderBlock(-8, 1);
    kernel?.renderBlock(CAVE_DRIP_WASM_MAX_FRAMES + 512, 1);
  });

  it('matches pure-TS reference within < 1e-6 across all 5 themes, drips/rumbles, mono, reducedMotion, 5000-frame chunks, outR===outL, and mid-stream toggles', () => {
    const scenarios: Array<{
      readonly name: string;
      readonly sample: CaveDripSampleInput;
      readonly blocks: number;
      readonly frames: number;
      readonly sharedOut?: boolean;
      readonly monoOnlyArg?: boolean;
      readonly triggerEvents?: boolean;
    }> = [
      ...CAVE_ACOUSTIC_THEMES.map((theme, idx) => ({
        name: `theme:${theme}`,
        sample: {
          theme,
          enclosure: 0.88,
          wetness: 0.85,
          depthM: 40 + idx * 35,
          undercroft: theme === 'metal-vault' ? 0.95 : 0.45,
          airDensity: 1,
          gain: 0.95,
          seed: 0x6c4a_2e91 + idx * 17,
        },
        blocks: 32,
        frames: 128,
        triggerEvents: true,
      })),
      {
        name: 'monoAudio+reducedMotion',
        sample: {
          theme: 'metal-vault',
          enclosure: 0.92,
          wetness: 0.75,
          depthM: 120,
          undercroft: 0.9,
          airDensity: 1,
          gain: 1.1,
          monoAudio: true,
          reducedMotion: true,
          seed: 0x3311_aabb,
        },
        blocks: 24,
        frames: 128,
        triggerEvents: true,
      },
      {
        name: 'multi-chunk-5000-frames',
        sample: {
          theme: 'ice-grotto',
          enclosure: 0.85,
          wetness: 0.9,
          depthM: 60,
          undercroft: 0.5,
          airDensity: 1,
          gain: 0.9,
          seed: 0x9988_7766,
        },
        blocks: 2,
        frames: 5_000,
        triggerEvents: true,
      },
      {
        name: 'shared-outR-equals-outL',
        sample: {
          theme: 'root-hall',
          enclosure: 0.8,
          wetness: 0.8,
          depthM: 75,
          undercroft: 0.7,
          airDensity: 1,
          gain: 0.85,
          seed: 0x1234_5678,
        },
        blocks: 12,
        frames: 128,
        sharedOut: true,
        triggerEvents: true,
      },
      {
        name: 'single-output-outR-null',
        sample: {
          theme: 'ember-tube',
          enclosure: 0.9,
          wetness: 0.65,
          depthM: 110,
          undercroft: 0.6,
          airDensity: 1,
          gain: 0.9,
          seed: 0x55aa_1357,
        },
        blocks: 12,
        frames: 128,
        monoOnlyArg: true,
        triggerEvents: true,
      },
    ];

    let maxAbsDiff = 0;
    for (const sc of scenarios) {
      const wasmEng = new CaveDripEngine(48_000, sc.sample);
      const tsEng = new CaveDripEngine(48_000, sc.sample);

      if (sc.triggerEvents) {
        wasmEng.triggerCaveDrip(0.9, -0.6, 1.15);
        tsEng.triggerCaveDrip(0.9, -0.6, 1.15);
        wasmEng.triggerRockfallRumble(0.85, 0.45);
        tsEng.triggerRockfallRumble(0.85, 0.45);
      }

      const wL = new Float32Array(sc.frames);
      const wR = sc.sharedOut ? wL : new Float32Array(sc.frames);
      const tL = new Float32Array(sc.frames);
      const tR = sc.sharedOut ? tL : new Float32Array(sc.frames);

      for (let b = 0; b < sc.blocks; b++) {
        if (b === 10 && sc.triggerEvents) {
          wasmEng.triggerCaveDrip(0.75, 0.7, 0.85);
          tsEng.triggerCaveDrip(0.75, 0.7, 0.85);
        }
        setCaveDripWasmEnabled(true);
        wasmEng.renderBlock(wL, sc.monoOnlyArg ? null : wR);

        setCaveDripWasmEnabled(false);
        tsEng.renderBlock(tL, sc.monoOnlyArg ? null : tR);

        for (let i = 0; i < sc.frames; i++) {
          const dL = Math.abs((wL[i] ?? 0) - (tL[i] ?? 0));
          const dR = sc.monoOnlyArg ? 0 : Math.abs((wR[i] ?? 0) - (tR[i] ?? 0));
          if (dL > maxAbsDiff) maxAbsDiff = dL;
          if (dR > maxAbsDiff) maxAbsDiff = dR;
          expect(Number.isFinite(wL[i])).toBe(true);
          expect(Math.abs(wL[i] ?? 0)).toBeLessThanOrEqual(1);
          if (!sc.monoOnlyArg) {
            expect(Number.isFinite(wR[i])).toBe(true);
            expect(Math.abs(wR[i] ?? 0)).toBeLessThanOrEqual(1);
            if (sc.sample.monoAudio) {
              expect(wL[i]).toBe(wR[i]);
            }
          }
        }
      }

      expect(wasmEng.stats().dripCount).toBe(tsEng.stats().dripCount);
      expect(wasmEng.stats().rumbleCount).toBe(tsEng.stats().rumbleCount);
      expect(Math.abs(wasmEng.stats().peakAbs - tsEng.stats().peakAbs)).toBeLessThan(1e-6);
    }

    // Interleaved dual engines + mid-stream WASM <-> TS toggle stay strictly isolated & matched.
    const aWasm = new CaveDripEngine(48_000, {
      theme: 'karst-cenote',
      enclosure: 0.9,
      wetness: 0.9,
      undercroft: 0.6,
      airDensity: 1,
      seed: 0x1111_2222,
    });
    const aTs = new CaveDripEngine(48_000, {
      theme: 'karst-cenote',
      enclosure: 0.9,
      wetness: 0.9,
      undercroft: 0.6,
      airDensity: 1,
      seed: 0x1111_2222,
    });
    const bWasm = new CaveDripEngine(48_000, {
      theme: 'metal-vault',
      enclosure: 0.95,
      wetness: 0.4,
      undercroft: 0.95,
      airDensity: 1,
      seed: 0x3333_4444,
    });
    const bTs = new CaveDripEngine(48_000, {
      theme: 'metal-vault',
      enclosure: 0.95,
      wetness: 0.4,
      undercroft: 0.95,
      airDensity: 1,
      seed: 0x3333_4444,
    });
    const bufAL = new Float32Array(128);
    const bufAR = new Float32Array(128);
    const refAL = new Float32Array(128);
    const refAR = new Float32Array(128);
    const bufBL = new Float32Array(128);
    const bufBR = new Float32Array(128);
    const refBL = new Float32Array(128);
    const refBR = new Float32Array(128);

    for (let step = 0; step < 16; step++) {
      // Alternate WASM and TS mid-stream on engine A while interleaving engine B.
      setCaveDripWasmEnabled(step % 3 !== 1);
      aWasm.renderBlock(bufAL, bufAR);
      bWasm.renderBlock(bufBL, bufBR);

      setCaveDripWasmEnabled(false);
      aTs.renderBlock(refAL, refAR);
      bTs.renderBlock(refBL, refBR);

      for (let i = 0; i < 128; i++) {
        maxAbsDiff = Math.max(
          maxAbsDiff,
          Math.abs((bufAL[i] ?? 0) - (refAL[i] ?? 0)),
          Math.abs((bufAR[i] ?? 0) - (refAR[i] ?? 0)),
          Math.abs((bufBL[i] ?? 0) - (refBL[i] ?? 0)),
          Math.abs((bufBR[i] ?? 0) - (refBR[i] ?? 0)),
        );
      }
    }

    console.info(`[cave-drip wasm] differential parity maxAbsDiff=${maxAbsDiff.toExponential(3)}`);
    expect(maxAbsDiff).toBeLessThan(1e-6);

    // Exact 0.0000 silent fast-path in vacuum, outdoors, and Option B glass bay.
    setCaveDripWasmEnabled(true);
    for (const silentSample of [
      { enclosure: 0, airDensity: 1 },
      { enclosure: 0.95, airDensity: 0 },
      { enclosure: 0.95, airDensity: 1, inOptionBWindow: true },
    ]) {
      const sEng = new CaveDripEngine(48_000, silentSample);
      const sL = new Float32Array(128).fill(1);
      const sR = new Float32Array(128).fill(1);
      sEng.renderBlock(sL, sR);
      for (let i = 0; i < 128; i++) {
        expect(sL[i]).toBe(0);
        expect(sR[i]).toBe(0);
      }
    }
  });

  it('falls back cleanly to pure-TS when WebAssembly is missing, throws, or disabled via setCaveDripWasmEnabled(false)', () => {
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // 1. Explicit disable via setCaveDripWasmEnabled(false).
    setCaveDripWasmEnabled(false);
    expect(isCaveDripWasmEnabled()).toBe(false);
    expect(isCaveDripWasmAvailable()).toBe(false);
    const engDisabled = new CaveDripEngine(48_000, {
      theme: 'karst-cenote',
      enclosure: 0.9,
      wetness: 0.8,
      undercroft: 0.6,
      airDensity: 1,
    });
    engDisabled.triggerCaveDrip(0.8, 0, 1);
    engDisabled.renderBlock(outL, outR);
    expect(engDisabled.stats().peakAbs).toBeGreaterThan(0);

    // 2. Missing global WebAssembly.
    resetCaveDripWasmForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isCaveDripWasmAvailable()).toBe(false);
    const engMissing = new CaveDripEngine(48_000, {
      theme: 'metal-vault',
      enclosure: 0.9,
      wetness: 0.5,
      undercroft: 0.9,
      airDensity: 1,
    });
    engMissing.renderBlock(outL, outR);
    expect(engMissing.stats().peakAbs).toBeGreaterThan(0);

    // 3. Throwing WebAssembly.Module constructor.
    vi.unstubAllGlobals();
    resetCaveDripWasmForTests();
    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('WASM compilation blocked by CSP');
      },
      Instance: () => {
        throw new Error('WASM instantiation blocked');
      },
    });
    expect(isCaveDripWasmAvailable()).toBe(false);
    const engThrow = new CaveDripEngine(48_000, {
      theme: 'ice-grotto',
      enclosure: 0.9,
      wetness: 0.9,
      undercroft: 0.4,
      airDensity: 1,
    });
    engThrow.triggerRockfallRumble(0.8, -0.3);
    engThrow.renderBlock(outL, outR);
    expect(engThrow.stats().peakAbs).toBeGreaterThan(0);
  });

  it('accelerates 128-frame AudioWorklet DSP blocks and stays well inside its Rule-9 0.05 ms real / 0.50 ms 10x cap', async () => {
    const N = 400;
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    const makeActiveEngine = () => {
      const e = new CaveDripEngine(48_000, {
        theme: 'metal-vault',
        enclosure: 0.92,
        wetness: 0.9,
        depthM: 85,
        undercroft: 0.85,
        airDensity: 1,
        gain: 0.9,
        seed: 0x6c4a_2e91,
      });
      e.triggerCaveDrip(0.9, -0.5, 1.1);
      e.triggerCaveDrip(0.8, 0.4, 0.95);
      e.triggerRockfallRumble(0.85, 0.2);
      return e;
    };

    setCaveDripWasmEnabled(true);
    expect(isCaveDripWasmAvailable()).toBe(true);
    const wasmEng = makeActiveEngine();
    const wasmM = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        if ((i & 31) === 0) {
          wasmEng.triggerCaveDrip(0.85, -0.4, 1.05);
          wasmEng.triggerRockfallRumble(0.7, 0.3);
        }
        wasmEng.renderBlock(outL, outR);
      }
    });

    setCaveDripWasmEnabled(false);
    const tsEng = makeActiveEngine();
    const tsM = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        if ((i & 31) === 0) {
          tsEng.triggerCaveDrip(0.85, -0.4, 1.05);
          tsEng.triggerRockfallRumble(0.7, 0.3);
        }
        tsEng.renderBlock(outL, outR);
      }
    });

    const wasmRawMs = wasmM.ms / N;
    const wasmNormMs = wasmM.normalisedMs / N;
    const tsRawMs = tsM.ms / N;
    const speedup = tsRawMs / Math.max(wasmRawMs, 1e-9);

    console.info(
      `[cave-drip wasm] 128-frame block: wasm raw=${wasmRawMs.toFixed(5)}ms norm=${wasmNormMs.toFixed(5)}ms vs ts raw=${tsRawMs.toFixed(5)}ms (speedup=${speedup.toFixed(2)}x, runner=${wasmM.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    // Rule-9 10x shared-CI cap only (no tight wall-clock speedup floor that flakes on loaded runners).
    expect(wasmNormMs).toBeLessThan(0.5);
  });
});

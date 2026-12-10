import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isRedwoodCanopyWasmAvailable,
  isRedwoodCanopyWasmEnabled,
  REDWOOD_CANOPY_BUDGET_MS,
  REDWOOD_CANOPY_MODES,
  RedwoodCanopyEngine,
  type RedwoodCanopySampleInput,
  setRedwoodCanopyWasmEnabled,
} from './public.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import {
  AUDIO_REDWOOD_CANOPY_KERNEL_WASM_B64,
  AUDIO_REDWOOD_CANOPY_KERNEL_WASM_BYTES,
} from './wasm/bytes.ts';
import {
  decodeRedwoodCanopyWasmBase64,
  getRedwoodCanopyWasmBytes,
  getRedwoodCanopyWasmKernel,
  REDWOOD_CANOPY_WASM_MAX_BYTES,
  REDWOOD_CANOPY_WASM_PAGE_BYTES,
  resetRedwoodCanopyWasmForTests,
} from './wasm/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(here, 'wasm');

describe('audio/redwood-canopy hand-written WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setRedwoodCanopyWasmEnabled(true);
  });

  it('keeps binary <= 4,096 B, 0 imports, static 1-page memory, AudioWorklet-safe base64, and bit-exact wat2wasm match', () => {
    const wasmFile = new Uint8Array(readFileSync(join(wasmDir, 'redwood-canopy-kernel.wasm')));
    const decoded = getRedwoodCanopyWasmBytes();
    const watSrc = readFileSync(join(wasmDir, 'redwood-canopy-kernel.wat'), 'utf8');
    const bytesSrc = readFileSync(join(wasmDir, 'bytes.ts'), 'utf8');
    const indexSrc = readFileSync(join(wasmDir, 'index.ts'), 'utf8');

    expect(wasmFile.byteLength).toBeGreaterThan(0);
    expect(wasmFile.byteLength).toBeLessThanOrEqual(REDWOOD_CANOPY_WASM_MAX_BYTES);
    expect(AUDIO_REDWOOD_CANOPY_KERNEL_WASM_BYTES).toBe(wasmFile.byteLength);
    expect(decoded.byteLength).toBe(wasmFile.byteLength);
    for (let i = 0; i < wasmFile.byteLength; i++) {
      expect(decoded[i]).toBe(wasmFile[i]);
    }
    expect(decodeRedwoodCanopyWasmBase64(AUDIO_REDWOOD_CANOPY_KERNEL_WASM_B64).byteLength).toBe(
      wasmFile.byteLength,
    );
    expect(decodeRedwoodCanopyWasmBase64('').byteLength).toBe(0);
    expect(decodeRedwoodCanopyWasmBase64('!invalid!').byteLength).toBe(0);

    // Zero runtime `atob` or `Buffer` calls in bytes.ts / index.ts (AudioWorkletGlobalScope safe).
    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(stripComments(bytesSrc)).not.toMatch(/\b(atob|Buffer)\b/);
    expect(stripComments(indexSrc)).not.toMatch(/\b(atob|Buffer)\b/);

    // Static 1-page memory, zero `memory.grow`, zero imports (in non-comment WAT code).
    const watCode = watSrc.replace(/;;.*$/gm, '');
    expect(watCode).toContain('(memory (export "mem") 1 1)');
    expect(watCode).not.toContain('memory.grow');
    expect(watCode).not.toContain('(import ');

    expect(WebAssembly.validate(wasmFile)).toBe(true);
    const mod = new WebAssembly.Module(wasmFile);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('renderBlock');

    expect(isRedwoodCanopyWasmAvailable()).toBe(true);
    expect(isRedwoodCanopyWasmEnabled()).toBe(true);
    const kernel = getRedwoodCanopyWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.mem.buffer.byteLength).toBe(REDWOOD_CANOPY_WASM_PAGE_BYTES);

    // Bit-exact `build.ts --check` parity against `wat2wasm` when installed.
    if (resolveWat2Wasm()) {
      const out = execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(wasmDir, 'build.ts'), '--check'],
        { encoding: 'utf8' },
      );
      expect(out).toContain('OK: redwood-canopy-kernel.wasm');
    }
  });

  it('matches pure-TS DSP within maxAbsDiff < 1e-6 across all 4 modes, auto-drips/calls, monoAudio, reducedMotion, and 5,000-frame multi-chunk blocks', () => {
    let worstDiff = 0;

    for (const mode of REDWOOD_CANOPY_MODES) {
      const cfg: RedwoodCanopySampleInput = {
        mode,
        canopyDensity: 0.94,
        mistMoisture: 0.88,
        windSpeedMps: 14.5,
        duskFactor: 0.72,
        airDensity: 1.0,
        gain: 0.9,
        seed: `parity-${mode}`,
      };

      const wasmEng = new RedwoodCanopyEngine(48_000, cfg);
      const tsEng = new RedwoodCanopyEngine(48_000, cfg);
      wasmEng.triggerNeedleDrip(0.92, -0.65, 1.15);
      tsEng.triggerNeedleDrip(0.92, -0.65, 1.15);
      wasmEng.triggerCanopyCall(0.85, 0.55, 0.92);
      tsEng.triggerCanopyCall(0.85, 0.55, 0.92);

      const wL = new Float32Array(128);
      const wR = new Float32Array(128);
      const tL = new Float32Array(128);
      const tR = new Float32Array(128);

      // Run 260 blocks (~33,280 samples = ~0.69 s) so auto-scheduled drips and calls fire inside WASM.
      for (let b = 0; b < 260; b++) {
        if (b === 120) {
          wasmEng.setSample({ reducedMotion: true });
          tsEng.setSample({ reducedMotion: true });
        }
        if (b === 190) {
          wasmEng.setSample({ monoAudio: true, reducedMotion: false });
          tsEng.setSample({ monoAudio: true, reducedMotion: false });
        }
        setRedwoodCanopyWasmEnabled(true);
        wasmEng.process(wL, wR);
        setRedwoodCanopyWasmEnabled(false);
        tsEng.process(tL, tR);

        for (let i = 0; i < 128; i++) {
          const dL = Math.abs((wL[i] ?? 0) - (tL[i] ?? 0));
          const dR = Math.abs((wR[i] ?? 0) - (tR[i] ?? 0));
          if (dL > worstDiff) worstDiff = dL;
          if (dR > worstDiff) worstDiff = dR;
          if (b >= 190) {
            expect(wL[i]).toBe(wR[i]);
          }
        }
      }

      const wStats = wasmEng.stats();
      const tStats = tsEng.stats();
      expect(wStats.dripCount).toBe(tStats.dripCount);
      expect(wStats.callCount).toBe(tStats.callCount);
      expect(wStats.dripCount).toBeGreaterThanOrEqual(2);
      expect(wStats.activeVoices).toBe(tStats.activeVoices);
      expect(Math.abs(wStats.needleEnv - tStats.needleEnv)).toBeLessThan(1e-12);
      expect(Math.abs(wStats.trunkEnv - tStats.trunkEnv)).toBeLessThan(1e-12);
      expect(Math.abs(wStats.peakAbs - tStats.peakAbs)).toBeLessThan(1e-6);
    }

    // Multi-chunk (> 4,096 frames) single call parity + shared mono buffer (`outR === outL`).
    const bigCfg: RedwoodCanopySampleInput = {
      mode: 'cloud-canopy',
      canopyDensity: 0.9,
      mistMoisture: 0.85,
      windSpeedMps: 13,
      duskFactor: 0.6,
      airDensity: 1,
      gain: 0.85,
      seed: 0x1357_9bdf,
    };
    const bigWasm = new RedwoodCanopyEngine(48_000, bigCfg);
    const bigTs = new RedwoodCanopyEngine(48_000, bigCfg);
    bigWasm.triggerNeedleDrip(0.85, -0.4, 1.05);
    bigTs.triggerNeedleDrip(0.85, -0.4, 1.05);
    const bigWL = new Float32Array(5_000);
    const bigWR = new Float32Array(5_000);
    const bigTL = new Float32Array(5_000);
    const bigTR = new Float32Array(5_000);
    setRedwoodCanopyWasmEnabled(true);
    bigWasm.process(bigWL, bigWR);
    setRedwoodCanopyWasmEnabled(false);
    bigTs.process(bigTL, bigTR);
    for (let i = 0; i < 5_000; i++) {
      const dL = Math.abs((bigWL[i] ?? 0) - (bigTL[i] ?? 0));
      const dR = Math.abs((bigWR[i] ?? 0) - (bigTR[i] ?? 0));
      if (dL > worstDiff) worstDiff = dL;
      if (dR > worstDiff) worstDiff = dR;
    }

    // Shared `outR === outL` buffer parity.
    const monoBufW = new Float32Array(256);
    const monoBufT = new Float32Array(256);
    setRedwoodCanopyWasmEnabled(true);
    bigWasm.process(monoBufW, monoBufW);
    setRedwoodCanopyWasmEnabled(false);
    bigTs.process(monoBufT, monoBufT);
    for (let i = 0; i < 256; i++) {
      const d = Math.abs((monoBufW[i] ?? 0) - (monoBufT[i] ?? 0));
      if (d > worstDiff) worstDiff = d;
    }

    console.info(
      `[redwood-canopy-wasm] differential parity maxAbsDiff = ${worstDiff.toExponential(3)}`,
    );
    expect(worstDiff).toBeLessThan(1e-6);
  });

  it('isolates interleaved engines, supports mid-stream WASM<->TS toggles, enforces exact 0.0000 silence, and falls back when WebAssembly is missing or throws', () => {
    const cfgA: RedwoodCanopySampleInput = {
      mode: 'redwood-grove',
      canopyDensity: 0.9,
      windSpeedMps: 11,
      airDensity: 1,
      gain: 0.8,
      seed: 101,
    };
    const cfgB: RedwoodCanopySampleInput = {
      mode: 'timber-ridge',
      canopyDensity: 0.85,
      windSpeedMps: 15,
      airDensity: 1,
      gain: 0.75,
      seed: 202,
    };

    const engA = new RedwoodCanopyEngine(48_000, cfgA);
    const engB = new RedwoodCanopyEngine(48_000, cfgB);
    const refA = new RedwoodCanopyEngine(48_000, cfgA);
    const refB = new RedwoodCanopyEngine(48_000, cfgB);

    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    const rL = new Float32Array(128);
    const rR = new Float32Array(128);

    for (let b = 0; b < 24; b++) {
      // Toggle WASM <-> TS mid-stream on engA/engB while refA/refB stay pure-TS.
      setRedwoodCanopyWasmEnabled(b % 2 === 0);
      engA.process(aL, aR);
      engB.process(bL, bR);

      setRedwoodCanopyWasmEnabled(false);
      refA.process(rL, rR);
      for (let i = 0; i < 128; i++) {
        expect(Math.abs((aL[i] ?? 0) - (rL[i] ?? 0))).toBeLessThan(1e-6);
        expect(Math.abs((aR[i] ?? 0) - (rR[i] ?? 0))).toBeLessThan(1e-6);
      }
      refB.process(rL, rR);
      for (let i = 0; i < 128; i++) {
        expect(Math.abs((bL[i] ?? 0) - (rL[i] ?? 0))).toBeLessThan(1e-6);
        expect(Math.abs((bR[i] ?? 0) - (rR[i] ?? 0))).toBeLessThan(1e-6);
      }
    }

    // Exact 0.0000 silence fast-path under vacuum / Option B / wrecked / idle.
    setRedwoodCanopyWasmEnabled(true);
    for (const silentCfg of [
      { canopyDensity: 0.9, airDensity: 0 },
      { canopyDensity: 0.9, airDensity: 1, wrecked: true },
      { canopyDensity: 0.9, airDensity: 1, inOptionBWindow: true },
      { canopyDensity: 0.01, airDensity: 1 },
    ]) {
      const sEng = new RedwoodCanopyEngine(48_000, silentCfg);
      aL.fill(1);
      aR.fill(1);
      sEng.process(aL, aR);
      for (let i = 0; i < 128; i++) {
        expect(aL[i]).toBe(0);
        expect(aR[i]).toBe(0);
      }
    }

    // Transparent fallback when global WebAssembly is undefined or throws.
    const origWasm = globalThis.WebAssembly;
    try {
      resetRedwoodCanopyWasmForTests();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(isRedwoodCanopyWasmAvailable()).toBe(false);
      const missingEng = new RedwoodCanopyEngine(48_000, cfgA);
      missingEng.process(aL, aR);
      expect(Number.isFinite(aL[0])).toBe(true);

      resetRedwoodCanopyWasmForTests();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('CSP wasm-unsafe-eval blocked');
          },
          Instance: origWasm.Instance,
        },
        configurable: true,
        writable: true,
      });
      expect(isRedwoodCanopyWasmAvailable()).toBe(false);
      const throwEng = new RedwoodCanopyEngine(48_000, cfgA);
      throwEng.process(bL, bR);
      for (let i = 0; i < 128; i++) {
        expect(bL[i]).toBe(aL[i]);
        expect(bR[i]).toBe(aR[i]);
      }
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
        writable: true,
      });
      resetRedwoodCanopyWasmForTests();
    }
    expect(isRedwoodCanopyWasmAvailable()).toBe(true);
  });

  it('meets Rule-9 AudioWorklet 10x CPU budget (128-frame stereo block @ 48 kHz <= 0.50 ms cap)', async () => {
    setRedwoodCanopyWasmEnabled(true);
    expect(isRedwoodCanopyWasmAvailable()).toBe(true);

    const engine = new RedwoodCanopyEngine(48_000, {
      mode: 'redwood-grove',
      canopyDensity: 0.95,
      mistMoisture: 0.85,
      windSpeedMps: 14,
      duskFactor: 0.7,
      airDensity: 1,
      gain: 0.9,
      seed: 0x3b6d_8a27,
    });
    engine.triggerNeedleDrip(0.9, -0.5, 1.1);
    engine.triggerCanopyCall(0.85, 0.5, 0.95);

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 200;

    const m = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          engine.process(outL, outR);
        }
      },
      { rounds: 6, warmups: 2 },
    );

    const rawPerBlockMs = m.ms / BLOCKS;
    const normPerBlockMs = m.normalisedMs / BLOCKS;
    console.info(
      `[redwood-canopy-wasm] 128-frame stereo block: raw=${rawPerBlockMs.toFixed(4)}ms norm=${normPerBlockMs.toFixed(4)}ms (real <= ${REDWOOD_CANOPY_BUDGET_MS}ms, 10x cap <= ${(REDWOOD_CANOPY_BUDGET_MS * 10).toFixed(2)}ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(normPerBlockMs).toBeLessThan(REDWOOD_CANOPY_BUDGET_MS * 10);
  });
});

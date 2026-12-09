import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptySystemSpaceAudioParams, mergeSystemSpaceAudioParams } from './types.ts';
import { SystemSpaceVoice } from './voice.ts';
import { AUDIO_SYSTEM_SPACE_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeSystemSpaceWasmBase64,
  isSystemSpaceWasmActive,
  setForceSystemSpaceTsFallback,
} from './wasm/index.ts';

const dir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;

describe('audio/system-space WAT/WASM DSP kernel (#736)', () => {
  afterEach(() => {
    setForceSystemSpaceTsFallback(false);
    vi.unstubAllGlobals();
  });

  it('keeps system-space-kernel.wasm <= 4,096 B, zero imports, matching bytes.ts & build.ts --check', () => {
    const wasmPath = join(dir, 'wasm', 'system-space-kernel.wasm');
    const wasmBytes = readFileSync(wasmPath);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(wasmBytes.byteLength).toBeGreaterThan(256);

    const decoded = decodeSystemSpaceWasmBase64(AUDIO_SYSTEM_SPACE_KERNEL_WASM_B64);
    expect(Buffer.compare(Buffer.from(decoded), wasmBytes)).toBe(0);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['mem', 'renderBlock']);

    expect(() =>
      execFileSync(process.execPath, [join(dir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      }),
    ).not.toThrow();

    expect(isSystemSpaceWasmActive()).toBe(true);
  });

  it('decodes WASM cleanly without globalThis.atob (AudioWorkletGlobalScope safe) and toggles TS fallback', () => {
    vi.stubGlobal('atob', undefined);
    const decodedWithoutAtob = decodeSystemSpaceWasmBase64(AUDIO_SYSTEM_SPACE_KERNEL_WASM_B64);
    const wasmBytes = readFileSync(join(dir, 'wasm', 'system-space-kernel.wasm'));
    expect(Buffer.compare(Buffer.from(decodedWithoutAtob), wasmBytes)).toBe(0);

    setForceSystemSpaceTsFallback(true);
    expect(isSystemSpaceWasmActive()).toBe(false);
    setForceSystemSpaceTsFallback(false);
    expect(isSystemSpaceWasmActive()).toBe(true);
  });

  it('matches TS reference within <= 1e-6 across all buses, 4 event kinds, chunking, mono & interleaved voices', () => {
    const runScenario = (
      sampleRate: number,
      seed: number,
      blocks: number,
      blockSize: number,
      monoArg: boolean,
      nullRight: boolean,
    ) => {
      const voice = new SystemSpaceVoice(sampleRate, seed);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      const recordedL = new Float32Array(blocks * blockSize);
      const recordedR = new Float32Array(blocks * blockSize);
      const activeVoices = new Int32Array(blocks);

      const base = emptySystemSpaceAudioParams();
      for (let b = 0; b < blocks; b++) {
        if (b === 0) voice.triggerEvent('gate-jump', 0.6, 0.95);
        if (b === 3) voice.triggerEvent('rim-launch', -0.7, 0.85);
        if (b === 6) voice.triggerEvent('plasma-entry', 0.4, 0.9);
        if (b === 9) voice.triggerEvent('dock-seal', -0.2, 0.8);

        const patch = mergeSystemSpaceAudioParams(
          { ...base },
          {
            active: true,
            phase: b % 2 === 0 ? 'launching' : 'returning',
            phaseProgress: (b % 10) / 10,
            cabinPressurized: true,
            cabinLevel: 0.78,
            launchDrive: 0.65,
            launchSpeedFactor: 0.55,
            returnPlasma: 0.82,
            airDensity: 0.75,
            dockPan: b % 3 === 0 ? -0.45 : 0.35,
            masterGain: 1.15,
            mono: monoArg,
          },
        );
        voice.render(outL, nullRight ? null : outR, blockSize, patch);
        recordedL.set(outL, b * blockSize);
        if (!nullRight) recordedR.set(outR, b * blockSize);
        activeVoices[b] = voice.activeVoices;
      }
      return { recordedL, recordedR, activeVoices, totalEvents: voice.totalEvents };
    };

    const scenarios: Array<[number, number, number, number, boolean, boolean]> = [
      [48_000, 0x9e37_79b9, 240, 128, false, false],
      [48_000, 0x1234_5678, 12, 5000, false, false],
      [44_100, 0xfeed_face, 30, 128, true, false],
      [48_000, 777, 16, 128, false, true],
      [8_000, 99, 20, 77, false, false],
    ];

    let globalWorstDiff = 0;
    for (const [sr, seed, blocks, blockSize, monoArg, nullRight] of scenarios) {
      setForceSystemSpaceTsFallback(false);
      const wasmRes = runScenario(sr, seed, blocks, blockSize, monoArg, nullRight);

      setForceSystemSpaceTsFallback(true);
      const tsRes = runScenario(sr, seed, blocks, blockSize, monoArg, nullRight);

      expect(wasmRes.totalEvents).toBe(tsRes.totalEvents);
      expect(wasmRes.activeVoices).toEqual(tsRes.activeVoices);

      let worstDiff = 0;
      for (let i = 0; i < wasmRes.recordedL.length; i++) {
        const dL = Math.abs((wasmRes.recordedL[i] ?? 0) - (tsRes.recordedL[i] ?? 0));
        const dR = nullRight
          ? 0
          : Math.abs((wasmRes.recordedR[i] ?? 0) - (tsRes.recordedR[i] ?? 0));
        if (dL > worstDiff) worstDiff = dL;
        if (dR > worstDiff) worstDiff = dR;
      }
      if (worstDiff > globalWorstDiff) globalWorstDiff = worstDiff;
      expect(worstDiff).toBeLessThanOrEqual(1e-6);
    }

    // Interleaved dual voices & mid-stream WASM <-> TS toggle preserve exact per-voice state parity.
    setForceSystemSpaceTsFallback(false);
    const vWasmA = new SystemSpaceVoice(48_000, 101);
    const vWasmB = new SystemSpaceVoice(48_000, 202);
    vWasmA.triggerEvent('gate-jump', -0.5, 0.9);
    vWasmB.triggerEvent('dock-seal', 0.5, 0.9);

    setForceSystemSpaceTsFallback(true);
    const vTsA = new SystemSpaceVoice(48_000, 101);
    const vTsB = new SystemSpaceVoice(48_000, 202);
    vTsA.triggerEvent('gate-jump', -0.5, 0.9);
    vTsB.triggerEvent('dock-seal', 0.5, 0.9);

    const p = { active: true, phase: 'orbital' as const, cabinPressurized: true, masterGain: 0.9 };
    const l1 = new Float32Array(128);
    const r1 = new Float32Array(128);
    const l2 = new Float32Array(128);
    const r2 = new Float32Array(128);

    for (let step = 0; step < 8; step++) {
      setForceSystemSpaceTsFallback(step % 2 === 1);
      vWasmA.render(l1, r1, 128, p);
      vWasmB.render(l2, r2, 128, p);
      const snapL = Float32Array.from(l2);
      const snapR = Float32Array.from(r2);

      setForceSystemSpaceTsFallback(true);
      vTsA.render(l1, r1, 128, p);
      vTsB.render(l2, r2, 128, p);

      let toggleDiff = 0;
      for (let i = 0; i < 128; i++) {
        toggleDiff = Math.max(
          toggleDiff,
          Math.abs((snapL[i] ?? 0) - (l2[i] ?? 0)),
          Math.abs((snapR[i] ?? 0) - (r2[i] ?? 0)),
        );
      }
      expect(toggleDiff).toBeLessThanOrEqual(1e-6);
    }

    console.log(
      `[audio/system-space-wasm] worstAbsDiff=${globalWorstDiff.toExponential(3)} (<= 1e-6)`,
    );
  });

  it('beats TS DSP fallback in ABBA benchmark and meets < 0.50 ms/block Rule-9 budget via measureBudget', async () => {
    const frames = 128;
    const blocks = 128;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    const patch = mergeSystemSpaceAudioParams(emptySystemSpaceAudioParams(), {
      active: true,
      phase: 'returning',
      cabinPressurized: true,
      cabinLevel: 0.78,
      launchDrive: 0.6,
      launchSpeedFactor: 0.7,
      returnPlasma: 0.85,
      airDensity: 0.75,
      dockPan: 0.35,
      masterGain: 0.9,
    });

    const vWasm = new SystemSpaceVoice(48_000, 999);
    const vTs = new SystemSpaceVoice(48_000, 999);
    vWasm.triggerEvent('gate-jump', 0.3, 0.9);
    vTs.triggerEvent('gate-jump', 0.3, 0.9);

    setForceSystemSpaceTsFallback(false);
    const wasmRes = await measureBudget(
      () => {
        for (let i = 0; i < blocks; i++) {
          if (i % 64 === 0) vWasm.triggerEvent('gate-jump', 0.3, 0.9);
          vWasm.render(left, right, frames, patch);
        }
      },
      { rounds: 8, warmups: 3, pauseMs: 10 },
    );

    setForceSystemSpaceTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let i = 0; i < blocks; i++) {
          if (i % 64 === 0) vTs.triggerEvent('gate-jump', 0.3, 0.9);
          vTs.render(left, right, frames, patch);
        }
      },
      { rounds: 8, warmups: 3, pauseMs: 10 },
    );

    const vContWasm = new SystemSpaceVoice(48_000, 111);
    const vContTs = new SystemSpaceVoice(48_000, 111);
    setForceSystemSpaceTsFallback(false);
    const contWasm = await measureBudget(
      () => {
        for (let i = 0; i < blocks; i++) {
          vContWasm.render(left, right, frames, patch);
        }
      },
      { rounds: 8, warmups: 3, pauseMs: 10 },
    );
    setForceSystemSpaceTsFallback(true);
    const contTs = await measureBudget(
      () => {
        for (let i = 0; i < blocks; i++) {
          vContTs.render(left, right, frames, patch);
        }
      },
      { rounds: 8, warmups: 3, pauseMs: 10 },
    );
    setForceSystemSpaceTsFallback(false);

    const wasmUsPerBlock = (wasmRes.ms * 1000) / blocks;
    const tsUsPerBlock = (tsRes.ms * 1000) / blocks;
    const contWasmUs = (contWasm.ms * 1000) / blocks;
    const contTsUs = (contTs.ms * 1000) / blocks;
    const normMsPerBlock = wasmRes.normalisedMs / blocks;
    const speedup = tsRes.ms / wasmRes.ms;
    const contSpeedup = contTs.ms / contWasm.ms;

    console.log(
      `[audio/system-space-wasm] 128-frame stereo active+event: WASM=${wasmUsPerBlock.toFixed(3)} us/blk vs TS=${tsUsPerBlock.toFixed(3)} us/blk (${speedup.toFixed(2)}x); continuous: WASM=${contWasmUs.toFixed(3)} us/blk vs TS=${contTsUs.toFixed(3)} us/blk (${contSpeedup.toFixed(2)}x), norm=${(normMsPerBlock * 1000).toFixed(3)} us/blk, budget 500 us`,
    );

    // Budget: < 0.50 ms/block (500 us; Rule-9 10x constant CI ceiling = 5.0 ms/block).
    expect(normMsPerBlock).toBeLessThan(5.0);
    expect(speedup).toBeGreaterThan(1.1);
    expect(contSpeedup).toBeGreaterThan(1.1);
  });
});

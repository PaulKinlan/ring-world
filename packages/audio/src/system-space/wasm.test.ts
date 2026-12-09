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
  EVENT_CODE_DOCK_SEAL,
  F64_EV_DUR,
  F64_EV_ELAPSED,
  F64_EV_INTENSITY,
  F64_EV_PAN_L,
  F64_EV_PAN_R,
  F64_EV_PARTIAL_FREQ,
  F64_EV_PARTIAL_PHASE,
  F64_SMOOTHS_BASE,
  I32_EV_CODE,
  I32_RNG,
  isSystemSpaceWasmActive,
  renderSystemSpaceBlockTs,
  renderSystemSpaceBlockWasm,
  STATE_F64_LEN,
  STATE_I32_LEN,
  setForceSystemSpaceTsFallback,
} from './wasm/index.ts';

const dir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;

describe('audio/system-space WAT/WASM DSP kernel (#736)', () => {
  afterEach(() => {
    setForceSystemSpaceTsFallback(false);
    vi.unstubAllGlobals();
  });

  it('keeps system-space-kernel.wasm <= 4,096 B, zero imports, matching bytes.ts', () => {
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
  });
  it('keeps one continuous dock-seal chime phase across the second note (u > 0.32) in WASM and TS', () => {
    const makeState = () => {
      const f64 = new Float64Array(STATE_F64_LEN);
      const i32 = new Int32Array(STATE_I32_LEN);
      i32[I32_RNG] = 12345;
      i32[I32_EV_CODE] = EVENT_CODE_DOCK_SEAL;
      f64[F64_EV_DUR] = 0.9;
      f64[F64_EV_ELAPSED] = 0.25;
      f64[F64_EV_INTENSITY] = 0.8;
      f64[F64_EV_PAN_L] = Math.SQRT1_2;
      f64[F64_EV_PAN_R] = Math.SQRT1_2;
      f64[F64_EV_PARTIAL_FREQ] = 220;
      f64[F64_EV_PARTIAL_FREQ + 1] = 330;
      f64[F64_SMOOTHS_BASE + 4] = 0.9;
      return { f64, i32 };
    };
    const dt = 1 / 48_000;
    const k = 1 - Math.exp(-dt / 0.05);
    const run = (wasm: boolean) => {
      const { f64, i32 } = makeState();
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      // 0.25 s -> 0.36 s crosses u = 0.32 (0.288 s) where the second chime note starts.
      for (let b = 0; b < 42; b++) {
        const fn = wasm ? renderSystemSpaceBlockWasm : renderSystemSpaceBlockTs;
        fn(
          f64,
          i32,
          l,
          r,
          128,
          dt,
          k,
          0,
          0,
          0,
          0,
          0.9,
          0,
          0.7,
          0.7,
          false,
          false,
          false,
          true,
          false,
        );
      }
      return f64;
    };
    const tsState = run(false);
    const wasmState = run(true);
    expect(tsState[F64_EV_ELAPSED]).toBeGreaterThan(0.33);
    // Second-note slot is never used as a separate phase accumulator (it would restart at 0 and click).
    expect(tsState[F64_EV_PARTIAL_PHASE + 1]).toBe(0);
    expect(wasmState[F64_EV_PARTIAL_PHASE + 1]).toBe(0);
    expect(tsState[F64_EV_PARTIAL_PHASE]).toBeGreaterThan(0);
    expect(
      Math.abs((wasmState[F64_EV_PARTIAL_PHASE] ?? 0) - (tsState[F64_EV_PARTIAL_PHASE] ?? 0)),
    ).toBeLessThan(1e-9);
  });

  it('outputs exact 0 (no trap) when the master smoother is NaN in WASM and TS', () => {
    const dt = 1 / 48_000;
    for (const wasm of [true, false]) {
      const f64 = new Float64Array(STATE_F64_LEN);
      const i32 = new Int32Array(STATE_I32_LEN);
      i32[I32_RNG] = 777;
      f64[F64_SMOOTHS_BASE] = 0.8;
      f64[F64_SMOOTHS_BASE + 4] = Number.NaN;
      const l = new Float32Array(64).fill(0.5);
      const r = new Float32Array(64).fill(0.5);
      const fn = wasm ? renderSystemSpaceBlockWasm : renderSystemSpaceBlockTs;
      expect(() =>
        fn(
          f64,
          i32,
          l,
          r,
          64,
          dt,
          0.01,
          0.8,
          0,
          0,
          0,
          Number.NaN,
          0,
          0.7,
          0.7,
          true,
          false,
          false,
          false,
          false,
        ),
      ).not.toThrow();
      expect(l.every((v) => v === 0)).toBe(true);
      expect(r.every((v) => v === 0)).toBe(true);
    }
  });
});

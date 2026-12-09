import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyFootstepParams,
  FOOTSTEP_MATERIALS,
  type FootstepKind,
  type FootstepMaterial,
} from './types.ts';
import { FootstepVoice } from './voice.ts';
import { FOOTSTEPS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  FOOTSTEPS_MAX_BLOCK_SAMPLES,
  getFootstepsWasmKernel,
  isFootstepsWasmActive,
  setFootstepsWasmDisabledForTest,
} from './wasm/index.ts';

const RATE = 48_000;
const BLOCK = 128;

function decodeB64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function renderAll(
  voice: FootstepVoice,
  blocks: number,
  blockLen = BLOCK,
  params = emptyFootstepParams(),
  withRight = true,
): { left: Float32Array; right: Float32Array } {
  const total = blocks * blockLen;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(blockLen);
  const br = withRight ? new Float32Array(blockLen) : null;
  for (let b = 0; b < blocks; b++) {
    voice.render(bl, br, blockLen, params);
    left.set(bl, b * blockLen);
    if (br) right.set(br, b * blockLen);
  }
  return { left, right };
}

describe('FootstepVoice WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setFootstepsWasmDisabledForTest(false);
  });

  it('compiles synchronously under <= 4,096 B with zero WebAssembly imports', () => {
    const raw = decodeB64(FOOTSTEPS_KERNEL_WASM_B64);
    expect(raw.byteLength).toBeGreaterThan(0);
    expect(raw.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(raw as BufferSource)).toBe(true);

    const mod = new WebAssembly.Module(raw as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isFootstepsWasmActive()).toBe(true);
    const kernel = getFootstepsWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.byteLength).toBe(raw.byteLength);

    setFootstepsWasmDisabledForTest(true);
    expect(isFootstepsWasmActive()).toBe(false);
    setFootstepsWasmDisabledForTest(false);
    expect(isFootstepsWasmActive()).toBe(true);
  });

  it('matches pure TypeScript within <= 1e-6 float32 across all 7 materials, land impacts, mono, and voice-stealing', () => {
    const scenarios: Array<{
      readonly mat: FootstepMaterial;
      readonly kind: FootstepKind;
      readonly intensity: number;
      readonly pan: number;
      readonly mono?: boolean;
      readonly withRight?: boolean;
    }> = FOOTSTEP_MATERIALS.map((mat, idx) => ({
      mat,
      kind: idx % 3 === 0 ? 'land' : 'step',
      intensity: 0.45 + idx * 0.08,
      pan: idx % 2 === 0 ? 0.65 : -0.45,
    }));
    scenarios.push(
      { mat: 'sand', kind: 'step', intensity: 0.9, pan: 0.85, mono: true },
      { mat: 'metal', kind: 'land', intensity: 1.0, pan: 1.0, withRight: false },
    );

    let worstDiff = 0;
    for (const sc of scenarios) {
      const seed = 0x1357_2468 ^ sc.mat.length;
      const params = { ...emptyFootstepParams(), mono: sc.mono ?? false };

      setFootstepsWasmDisabledForTest(false);
      const vWasm = new FootstepVoice(RATE, seed);
      vWasm.trigger(sc.mat, sc.kind, sc.intensity, sc.pan);
      const outWasm = renderAll(vWasm, 80, BLOCK, params, sc.withRight ?? true);

      setFootstepsWasmDisabledForTest(true);
      const vTs = new FootstepVoice(RATE, seed);
      vTs.trigger(sc.mat, sc.kind, sc.intensity, sc.pan);
      const outTs = renderAll(vTs, 80, BLOCK, params, sc.withRight ?? true);

      expect(vWasm.activeVoices).toBe(vTs.activeVoices);
      expect(vWasm.frames).toBe(vTs.frames);
      for (let i = 0; i < outWasm.left.length; i++) {
        const dL = Math.abs((outWasm.left[i] ?? 0) - (outTs.left[i] ?? 0));
        const dR = Math.abs((outWasm.right[i] ?? 0) - (outTs.right[i] ?? 0));
        worstDiff = Math.max(worstDiff, dL, dR);
        expect(dL).toBeLessThanOrEqual(1e-6);
        expect(dR).toBeLessThanOrEqual(1e-6);
      }
    }

    // 6-trigger voice-stealing + multi-rate (44.1 kHz & 96 kHz) parity sweep.
    for (const sr of [44_100, 96_000]) {
      setFootstepsWasmDisabledForTest(false);
      const vW = new FootstepVoice(sr, 777);
      setFootstepsWasmDisabledForTest(true);
      const vT = new FootstepVoice(sr, 777);

      const blW = new Float32Array(BLOCK);
      const brW = new Float32Array(BLOCK);
      const blT = new Float32Array(BLOCK);
      const brT = new Float32Array(BLOCK);

      for (let b = 0; b < 36; b++) {
        if (b % 4 === 0) {
          const mat = FOOTSTEP_MATERIALS[b % FOOTSTEP_MATERIALS.length] ?? 'rock';
          setFootstepsWasmDisabledForTest(false);
          vW.trigger(mat, b % 8 === 0 ? 'land' : 'step', 0.85, (b % 3) - 1);
          setFootstepsWasmDisabledForTest(true);
          vT.trigger(mat, b % 8 === 0 ? 'land' : 'step', 0.85, (b % 3) - 1);
        }
        setFootstepsWasmDisabledForTest(false);
        vW.render(blW, brW, BLOCK);
        setFootstepsWasmDisabledForTest(true);
        vT.render(blT, brT, BLOCK);
        for (let i = 0; i < BLOCK; i++) {
          const dL = Math.abs((blW[i] ?? 0) - (blT[i] ?? 0));
          const dR = Math.abs((brW[i] ?? 0) - (brT[i] ?? 0));
          worstDiff = Math.max(worstDiff, dL, dR);
          expect(dL).toBeLessThanOrEqual(1e-6);
          expect(dR).toBeLessThanOrEqual(1e-6);
        }
      }
    }

    console.info(
      `[footsteps-wasm parity] worst float32 maxAbsDiff=${worstDiff.toExponential(3)} (limit <= 1e-6)`,
    );
    expect(worstDiff).toBeLessThanOrEqual(1e-6);
  });

  it('isolates interleaved voices, handles >4096 chunks, preserves mid-step TS fallback, and flushes denormals/vacuum', () => {
    const a = new FootstepVoice(RATE, 11);
    const b = new FootstepVoice(RATE, 22);
    const refA = new FootstepVoice(RATE, 11);
    const refB = new FootstepVoice(RATE, 22);

    a.trigger('water', 'step', 0.9, -0.5);
    refA.trigger('water', 'step', 0.9, -0.5);
    b.trigger('metal', 'land', 0.85, 0.4);
    refB.trigger('metal', 'land', 0.85, 0.4);

    const outA = renderAll(refA, 16);
    const outB = renderAll(refB, 16);
    const bl = new Float32Array(BLOCK);
    const br = new Float32Array(BLOCK);
    for (let blk = 0; blk < 16; blk++) {
      a.render(bl, br, BLOCK);
      for (let i = 0; i < BLOCK; i++) {
        expect(bl[i]).toBe(outA.left[blk * BLOCK + i]);
        expect(br[i]).toBe(outA.right[blk * BLOCK + i]);
      }
      b.render(bl, br, BLOCK);
      for (let i = 0; i < BLOCK; i++) {
        expect(bl[i]).toBe(outB.left[blk * BLOCK + i]);
        expect(br[i]).toBe(outB.right[blk * BLOCK + i]);
      }
    }

    // Chunked > 4096-frame render parity against TS.
    const bigLen = FOOTSTEPS_MAX_BLOCK_SAMPLES + 512;
    const wL = new Float32Array(bigLen);
    const wR = new Float32Array(bigLen);
    const tL = new Float32Array(bigLen);
    const tR = new Float32Array(bigLen);
    setFootstepsWasmDisabledForTest(false);
    const bigW = new FootstepVoice(RATE, 909);
    bigW.trigger('snow', 'step', 0.9, 0.25);
    bigW.render(wL, wR, bigLen);

    setFootstepsWasmDisabledForTest(true);
    const bigT = new FootstepVoice(RATE, 909);
    bigT.trigger('snow', 'step', 0.9, 0.25);
    bigT.render(tL, tR, bigLen);
    for (let i = 0; i < bigLen; i++) {
      expect(Math.abs((wL[i] ?? 0) - (tL[i] ?? 0))).toBeLessThanOrEqual(1e-6);
      expect(Math.abs((wR[i] ?? 0) - (tR[i] ?? 0))).toBeLessThanOrEqual(1e-6);
    }

    // Mid-utterance switch from WASM -> TS -> vacuum -> zero output + activeVoices=0.
    setFootstepsWasmDisabledForTest(false);
    const sw = new FootstepVoice(RATE, 515);
    sw.trigger('metal', 'land', 1, 0);
    sw.render(bl, br, BLOCK);
    expect(sw.activeVoices).toBe(1);
    setFootstepsWasmDisabledForTest(true);
    sw.render(bl, br, BLOCK, { gain: 1e-18 });
    for (let i = 0; i < BLOCK; i++) {
      expect(Number.isFinite(bl[i] ?? 0)).toBe(true);
      expect(Number.isFinite(br[i] ?? 0)).toBe(true);
    }
    sw.render(bl, br, BLOCK, { airDensity: 0 });
    expect(sw.activeVoices).toBe(0);
    expect(bl.every((v) => v === 0)).toBe(true);
    expect(br.every((v) => v === 0)).toBe(true);
  });

  it('benchmarks WASM vs TS throughput within Rule-9 10x CI budget (< 1.0 ms/quantum)', async () => {
    const QUANTA = 200;
    const params = emptyFootstepParams();
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);

    const run = (voice: FootstepVoice) => {
      for (let i = 0; i < QUANTA; i++) {
        if (i % 25 === 0) {
          voice.trigger('sand', 'step', 0.7, -0.14);
          voice.trigger('water', 'step', 0.8, 0.14);
          voice.trigger('metal', 'land', 0.9, 0);
          voice.trigger('snow', 'step', 0.75, -0.14);
        }
        voice.render(left, right, BLOCK, params);
      }
    };

    setFootstepsWasmDisabledForTest(false);
    const vWasm = new FootstepVoice(RATE, 42);
    const mWasm = await measureBudget(() => run(vWasm), { rounds: 5, warmups: 2, pauseMs: 10 });

    setFootstepsWasmDisabledForTest(true);
    const vTs = new FootstepVoice(RATE, 42);
    const mTs = await measureBudget(() => run(vTs), { rounds: 5, warmups: 2, pauseMs: 10 });
    setFootstepsWasmDisabledForTest(false);

    const wasmRawMs = mWasm.ms / QUANTA;
    const tsRawMs = mTs.ms / QUANTA;
    const wasmNormMs = mWasm.normalisedMs / QUANTA;
    const tsNormMs = mTs.normalisedMs / QUANTA;
    const rawSpeedup = wasmRawMs > 0 ? tsRawMs / wasmRawMs : 0;

    console.info(
      `[footsteps-wasm bench] 128-frame 4-slot stereo WASM raw=${wasmRawMs.toFixed(4)} ms (norm=${wasmNormMs.toFixed(4)} ms) vs TS raw=${tsRawMs.toFixed(4)} ms (norm=${tsNormMs.toFixed(4)} ms), rawSpeedup=${rawSpeedup.toFixed(2)}x`,
    );

    // Rule-9 constant ceiling only (real budget < 0.10 ms/quantum, 10x CI cap = 1.0 ms; never relative wasm < ts).
    expect(wasmNormMs).toBeLessThan(1.0);
  });
});

import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { emptyFaunaAudioParams, type FaunaAudioParams } from './types.ts';
import { FaunaVoice } from './voice.ts';
import { FAUNA_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  isFaunaWasmActive,
  resetFaunaWasmCacheForTest,
  setForceFaunaTsFallback,
} from './wasm/index.ts';

const RATE = 48_000;
const BLOCK = 128;

describe('FaunaVoice WAT/WASM DSP kernel', () => {
  it('compiles synchronously in <= 4,096 B with zero imports and matches TS fallback within <= 1e-6 across all voices and realms', () => {
    const rawBytes = Uint8Array.from(atob(FAUNA_KERNEL_WASM_B64), (c) => c.charCodeAt(0));
    expect(rawBytes.byteLength).toBeLessThanOrEqual(4096);
    const mod = new WebAssembly.Module(rawBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(isFaunaWasmActive()).toBe(true);

    const cases: Array<{
      name: string;
      sr: number;
      seed: number | bigint;
      blocks: number;
      blockSize: number;
      hasRight: boolean;
      triggerCalls: boolean;
      params: FaunaAudioParams[];
    }> = [
      {
        name: 'birds-gliders-herds-insects-stereo',
        sr: RATE,
        seed: 0x4152435741524405n,
        blocks: 80,
        blockSize: BLOCK,
        hasRight: true,
        triggerCalls: true,
        params: [
          {
            ...emptyFaunaAudioParams(),
            faunaDensity: 1,
            ecologyHealth: 1,
            birdActivity: 1,
            insectActivity: 1,
            gliderActivity: 1,
            herdProximity: 1,
            dawnDuskFactor: 1,
            gliderPan: -0.75,
            herdPan: 0.65,
            faunaGain: 1.5,
          },
          {
            ...emptyFaunaAudioParams(),
            faunaDensity: 0.85,
            birdActivity: 0.9,
            insectActivity: 0.8,
            gliderActivity: 0.7,
            herdProximity: 0.6,
            shelter: 0.6,
            submerged: 0.25,
          },
        ],
      },
      {
        name: 'mono-collapse',
        sr: RATE,
        seed: 0x9e3779b9,
        blocks: 40,
        blockSize: BLOCK,
        hasRight: true,
        triggerCalls: true,
        params: [
          {
            ...emptyFaunaAudioParams(),
            faunaDensity: 1,
            birdActivity: 1,
            insectActivity: 0.9,
            gliderActivity: 0.9,
            herdProximity: 0.9,
            gliderPan: -1,
            herdPan: 1,
            mono: true,
          },
        ],
      },
      {
        name: 'right-null-mono',
        sr: RATE,
        seed: 77,
        blocks: 40,
        blockSize: BLOCK,
        hasRight: false,
        triggerCalls: true,
        params: [
          {
            ...emptyFaunaAudioParams(),
            faunaDensity: 1,
            birdActivity: 0.8,
            insectActivity: 0.8,
            gliderActivity: 0.8,
            herdProximity: 0.8,
            gliderPan: 0.8,
            herdPan: -0.8,
          },
        ],
      },
      {
        name: 'low-rate-and-denormal-decay',
        sr: 960,
        seed: 42,
        blocks: 30,
        blockSize: BLOCK,
        hasRight: true,
        triggerCalls: true,
        params: [
          {
            ...emptyFaunaAudioParams(),
            faunaDensity: 1,
            birdActivity: 1,
            insectActivity: 1,
            gliderActivity: 1,
            herdProximity: 1,
          },
          {
            ...emptyFaunaAudioParams(),
            airDensity: 0,
            faunaDensity: 0,
          },
        ],
      },
      {
        name: 'multi-chunk-above-4096',
        sr: RATE,
        seed: 0x1234,
        blocks: 2,
        blockSize: 5120,
        hasRight: true,
        triggerCalls: true,
        params: [
          {
            ...emptyFaunaAudioParams(),
            faunaDensity: 1,
            birdActivity: 1,
            insectActivity: 1,
            gliderActivity: 1,
            herdProximity: 1,
          },
        ],
      },
    ];

    try {
      let globalWorst = 0;
      for (const c of cases) {
        const initP = c.params[0] ?? emptyFaunaAudioParams();
        setForceFaunaTsFallback(false);
        const wasmVoice = new FaunaVoice(c.sr, c.seed, initP);
        setForceFaunaTsFallback(true);
        const tsVoice = new FaunaVoice(c.sr, c.seed, initP);

        if (c.triggerCalls) {
          for (const voice of [wasmVoice, tsVoice]) {
            voice.triggerCall('bird', -0.4, 0.9);
            voice.triggerCall('bird', 0.5, 0.8);
            voice.triggerCall('glider', -0.7, 0.95);
            voice.triggerCall('herd', 0.6, 0.85);
          }
        }

        const wl = new Float32Array(c.blockSize);
        const wr = c.hasRight ? new Float32Array(c.blockSize) : null;
        const tl = new Float32Array(c.blockSize);
        const tr = c.hasRight ? new Float32Array(c.blockSize) : null;

        for (let b = 0; b < c.blocks; b++) {
          const cur = c.params[b % c.params.length] ?? emptyFaunaAudioParams();
          setForceFaunaTsFallback(false);
          wasmVoice.render(wl, wr, c.blockSize, cur);
          setForceFaunaTsFallback(true);
          tsVoice.render(tl, tr, c.blockSize, cur);

          for (let i = 0; i < c.blockSize; i++) {
            const dl = Math.abs((wl[i] ?? 0) - (tl[i] ?? 0));
            if (dl > globalWorst) globalWorst = dl;
            expect(dl, `${c.name} L[${b}:${i}]`).toBeLessThanOrEqual(1e-6);
            if (wr && tr) {
              const dr = Math.abs((wr[i] ?? 0) - (tr[i] ?? 0));
              if (dr > globalWorst) globalWorst = dr;
              expect(dr, `${c.name} R[${b}:${i}]`).toBeLessThanOrEqual(1e-6);
            }
          }
        }
        expect(wasmVoice.activeVoices).toBe(tsVoice.activeVoices);
        expect(wasmVoice.totalCalls).toBe(tsVoice.totalCalls);
      }
      expect(globalWorst).toBeLessThanOrEqual(1e-6);

      // Verify pure-JS base64 decoder when `atob` is absent (AudioWorkletGlobalScope).
      setForceFaunaTsFallback(false);
      vi.stubGlobal('atob', undefined);
      resetFaunaWasmCacheForTest();
      expect(isFaunaWasmActive()).toBe(true);

      // Verify transparent TS fallback when WebAssembly is unavailable or blocked.
      vi.stubGlobal('WebAssembly', undefined);
      resetFaunaWasmCacheForTest();
      expect(isFaunaWasmActive()).toBe(false);
      const fb = new FaunaVoice(RATE, 0x9e3779b9, cases[0]?.params[0] ?? emptyFaunaAudioParams());
      fb.triggerCall('bird', 0, 0.9);
      const l = new Float32Array(BLOCK);
      const r = new Float32Array(BLOCK);
      fb.render(l, r, BLOCK, cases[0]?.params[0] ?? emptyFaunaAudioParams());
      let sumSq = 0;
      for (let i = 0; i < BLOCK; i++) sumSq += (l[i] ?? 0) * (l[i] ?? 0);
      expect(Math.sqrt(sumSq / BLOCK)).toBeGreaterThan(0.001);
    } finally {
      vi.unstubAllGlobals();
      setForceFaunaTsFallback(false);
      resetFaunaWasmCacheForTest();
    }
  });

  it('meets Rule-9 constant CI timing ceiling under heavy simultaneous multi-voice load', async () => {
    const p: FaunaAudioParams = {
      ...emptyFaunaAudioParams(),
      faunaDensity: 1,
      ecologyHealth: 1,
      birdActivity: 1,
      insectActivity: 1,
      gliderActivity: 1,
      herdProximity: 1,
      dawnDuskFactor: 1,
    };
    const voice = new FaunaVoice(RATE, 0x41524357, p);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    const blocksPerBatch = 1000;

    const m = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerBatch; b++) {
          if ((b & 63) === 0) {
            voice.triggerCall('bird', -0.4, 0.85);
            voice.triggerCall('glider', 0.3, 0.8);
            voice.triggerCall('herd', 0.1, 0.75);
          }
          voice.render(l, r, BLOCK, p);
        }
      },
      { warmups: 1, rounds: 4, pauseMs: 10 },
    );
    const normUs = (m.normalisedMs / blocksPerBatch) * 1000;
    console.log(
      `[audio-fauna wasm] 128-sample multi-voice block: ${normUs.toFixed(2)} us/block (raw ${((m.ms / blocksPerBatch) * 1000).toFixed(2)} us, runner ${m.runnerFactor.toFixed(2)}x, 10x CI limit 3500 us)`,
    );
    expect(m.normalisedMs / blocksPerBatch).toBeLessThan(0.35 * 10);
  });
});

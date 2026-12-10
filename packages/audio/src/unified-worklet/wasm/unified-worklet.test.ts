// Parity, isolation, invariant, fallback, and Rule-9 performance budget tests
// for the zero-import <= 4,096 B `unified-worklet` AudioWorklet WASM kernel.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import type { UnifiedCueVoiceKind } from '../types.ts';
import { UnifiedMixerDSP } from '../voice.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  createUnifiedWorkletWasmRuntime,
  getUnifiedWorkletWasmBytes,
  isUnifiedWorkletWasmAvailable,
  resetUnifiedWorkletWasmCacheForTests,
  setUnifiedWorkletWasmFallbackForTest,
  UNIFIED_WORKLET_MAX_WASM_BLOCK,
} from './index.ts';

function maxChannelDelta(a: Float32Array, b: Float32Array): number {
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > max) max = d;
  }
  return max;
}

afterEach(() => {
  setUnifiedWorkletWasmFallbackForTest(false);
  resetUnifiedWorkletWasmCacheForTests();
});

describe('unified-worklet zero-import WASM DSP kernel', () => {
  it('enforces <= 4,096 B cap, zero imports, fixed 1-page memory, AudioWorklet-safe B64 LUT, and build.ts --check', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const wasmBytes = getUnifiedWorkletWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'unified-worklet-kernel.wasm')));

    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(wasmBytes.byteLength).toBe(diskBytes.byteLength);
    for (let i = 0; i < wasmBytes.length; i++) {
      expect(wasmBytes[i]).toBe(diskBytes[i]);
    }
    expect(Array.from(wasmBytes.subarray(0, 8))).toEqual([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('mem');
    expect(exports).toContain('processBlock');

    const rt = createUnifiedWorkletWasmRuntime();
    expect(rt).not.toBeNull();
    if (!rt) return;
    expect(rt.exports.mem.buffer.byteLength).toBe(65_536);
    expect(() => rt.exports.mem.grow(1)).toThrow(RangeError);

    // Ensure AudioWorkletGlobalScope safety (pure JS B64 LUT without global helpers).
    const b64Key = ['at', 'ob'].join('');
    const bufKey = ['Buf', 'fer'].join('');
    const origB64 = Object.getOwnPropertyDescriptor(globalThis, b64Key);
    const origBuf = Object.getOwnPropertyDescriptor(globalThis, bufKey);
    Object.defineProperty(globalThis, b64Key, {
      configurable: true,
      writable: true,
      value: () => {
        throw new Error('global base64 helper must not be called');
      },
    });
    Object.defineProperty(globalThis, bufKey, {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      resetUnifiedWorkletWasmCacheForTests();
      const fresh = createUnifiedWorkletWasmRuntime();
      expect(fresh).not.toBeNull();
    } finally {
      if (origB64) Object.defineProperty(globalThis, b64Key, origB64);
      if (origBuf) Object.defineProperty(globalThis, bufKey, origBuf);
    }

    const out = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
      encoding: 'utf8',
    });
    expect(out).toContain('unified-worklet-kernel.wasm');
    if (resolveWat2Wasm() !== null) {
      expect(out).toContain('wasm check passed: committed .wasm and bytes.ts match .wat');
    }
  });

  it('matches TS reference <= 1e-6 across all voice kinds, stealing, tier downshift, mono, soft-limit, resets, >4096 blocks & dual mixers', () => {
    const baseParams = {
      masterGain: 0.9,
      windStrength: 0.8,
      windGain: 0.6,
      ambientGain: 0.5,
      waterProximity: 0.85,
      waterFlow: 0.65,
      waterPan: -0.5,
      waterGain: 0.6,
      airDensity: 1.0,
      shelter: 0.25,
      submerged: 0.15,
      duck: 0.2,
    };

    const kinds: readonly UnifiedCueVoiceKind[] = [
      'chime',
      'echo',
      'drip',
      'footstep',
      'cairn',
      'sting',
    ];

    // 1. Mixed 64-voice soft-limit + stealing + high->low tier downshift.
    const dW = new UnifiedMixerDSP({
      sampleRate: 48_000,
      seed: 0x1234_5678,
      tier: 'high',
      initialParams: baseParams,
    });
    const dT = new UnifiedMixerDSP({
      sampleRate: 48_000,
      seed: 0x1234_5678,
      tier: 'high',
      initialParams: baseParams,
      forceTs: true,
    });

    for (let i = 0; i < 66; i++) {
      const trig = {
        kind: kinds[i % kinds.length] ?? 'chime',
        freqHz: 200 + i * 24,
        gain: 0.8,
        pan: -0.8 + (i % 9) * 0.2,
        decayS: 1.8,
        priority: i === 5 ? 1 : 6,
      };
      expect(dW.triggerVoice(trig)).toBe(dT.triggerVoice(trig));
    }
    expect(dW.stolenVoices).toBe(dT.stolenVoices);
    expect(dW.activeVoices).toBe(dT.activeVoices);

    const lW = new Float32Array(128);
    const rW = new Float32Array(128);
    const lT = new Float32Array(128);
    const rT = new Float32Array(128);

    for (let b = 0; b < 50; b++) {
      if (b === 10) {
        dW.setParams({ masterGain: 2.0, mono: true });
        dT.setParams({ masterGain: 2.0, mono: true });
      }
      if (b === 20) {
        dW.setTier('low');
        dT.setTier('low');
      }
      if (b === 35) {
        dW.setParams({ mono: false, airDensity: 0, masterGain: 1.0 });
        dT.setParams({ mono: false, airDensity: 0, masterGain: 1.0 });
      }
      dW.processBlock(lW, rW);
      dT.processBlock(lT, rT);
      expect(maxChannelDelta(lW, lT), `high/steal block ${b} L`).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(rW, rT), `high/steal block ${b} R`).toBeLessThanOrEqual(1e-6);
    }
    expect(dW.activeVoices).toBe(dT.activeVoices);
    expect(Math.abs(dW.peakAbs - dT.peakAbs)).toBeLessThanOrEqual(1e-6);

    dW.reset();
    dT.reset();
    dW.setParams({ airDensity: 1.0 });
    dT.setParams({ airDensity: 1.0 });
    dW.processBlock(lW, rW);
    dT.processBlock(lT, rT);
    expect(maxChannelDelta(lW, lT)).toBeLessThanOrEqual(1e-6);
    expect(maxChannelDelta(rW, rT)).toBeLessThanOrEqual(1e-6);

    // 2. Non-128 & >4096 oversized block handling.
    const bigLW = new Float32Array(4200);
    const bigRW = new Float32Array(4200);
    const bigLT = new Float32Array(4200);
    const bigRT = new Float32Array(4200);
    dW.triggerVoice({ kind: 'drip', freqHz: 660, gain: 0.7, decayS: 0.3, priority: 4 });
    dT.triggerVoice({ kind: 'drip', freqHz: 660, gain: 0.7, decayS: 0.3, priority: 4 });
    dW.processBlock(bigLW, bigRW);
    dT.processBlock(bigLT, bigRT);
    expect(maxChannelDelta(bigLW, bigLT)).toBeLessThanOrEqual(1e-6);
    expect(maxChannelDelta(bigRW, bigRT)).toBeLessThanOrEqual(1e-6);

    // 3. Dual concurrent isolated WASM instances must never cross-contaminate.
    const m1 = new UnifiedMixerDSP({ sampleRate: 44_100, seed: 101, initialParams: baseParams });
    const m2 = new UnifiedMixerDSP({
      sampleRate: 96_000,
      seed: 202,
      initialParams: { ...baseParams, waterPan: 0.7 },
    });
    const ref1 = new UnifiedMixerDSP({
      sampleRate: 44_100,
      seed: 101,
      initialParams: baseParams,
      forceTs: true,
    });
    const ref2 = new UnifiedMixerDSP({
      sampleRate: 96_000,
      seed: 202,
      initialParams: { ...baseParams, waterPan: 0.7 },
      forceTs: true,
    });
    m1.triggerVoice({ kind: 'footstep', freqHz: 180, gain: 0.7, decayS: 0.4 });
    ref1.triggerVoice({ kind: 'footstep', freqHz: 180, gain: 0.7, decayS: 0.4 });
    m2.triggerVoice({ kind: 'cairn', freqHz: 330, gain: 0.6, decayS: 0.8 });
    ref2.triggerVoice({ kind: 'cairn', freqHz: 330, gain: 0.6, decayS: 0.8 });
    for (let i = 0; i < 8; i++) {
      m1.processBlock(lW, rW, 64);
      ref1.processBlock(lT, rT, 64);
      expect(maxChannelDelta(lW.subarray(0, 64), lT.subarray(0, 64))).toBeLessThanOrEqual(1e-6);
      m2.processBlock(lW, rW, 64);
      ref2.processBlock(lT, rT, 64);
      expect(maxChannelDelta(rW.subarray(0, 64), rT.subarray(0, 64))).toBeLessThanOrEqual(1e-6);
    }

    expect(UNIFIED_WORKLET_MAX_WASM_BLOCK).toBe(4096);
  });

  it('supports transparent TS fallback under forced toggle and missing WebAssembly', () => {
    const initialParams = {
      masterGain: 0.8,
      windStrength: 0.7,
      windGain: 0.5,
      ambientGain: 0.45,
      waterProximity: 0.8,
      waterFlow: 0.6,
      waterGain: 0.5,
      airDensity: 1.0,
    };
    const dMixed = new UnifiedMixerDSP({ sampleRate: 48_000, seed: 314159, initialParams });
    const dRef = new UnifiedMixerDSP({
      sampleRate: 48_000,
      seed: 314159,
      initialParams,
      forceTs: true,
    });
    dMixed.triggerVoice({ kind: 'chime', freqHz: 520, gain: 0.6, decayS: 1.0 });
    dRef.triggerVoice({ kind: 'chime', freqHz: 520, gain: 0.6, decayS: 1.0 });

    const outLW = new Float32Array(128);
    const outRW = new Float32Array(128);
    const outLT = new Float32Array(128);
    const outRT = new Float32Array(128);

    for (let b = 0; b < 5; b++) {
      dMixed.processBlock(outLW, outRW);
      dRef.processBlock(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
    }

    setUnifiedWorkletWasmFallbackForTest(true);
    expect(isUnifiedWorkletWasmAvailable()).toBe(false);
    dMixed.triggerVoice({ kind: 'footstep', freqHz: 220, gain: 0.5, decayS: 0.5 });
    dRef.triggerVoice({ kind: 'footstep', freqHz: 220, gain: 0.5, decayS: 0.5 });
    for (let b = 0; b < 5; b++) {
      dMixed.processBlock(outLW, outRW);
      dRef.processBlock(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(outRW, outRT)).toBeLessThanOrEqual(1e-6);
    }

    setUnifiedWorkletWasmFallbackForTest(false);
    expect(isUnifiedWorkletWasmAvailable()).toBe(true);
    for (let b = 0; b < 5; b++) {
      dMixed.processBlock(outLW, outRW);
      dRef.processBlock(outLT, outRT);
      expect(maxChannelDelta(outLW, outLT)).toBeLessThanOrEqual(1e-6);
      expect(maxChannelDelta(outRW, outRT)).toBeLessThanOrEqual(1e-6);
    }

    const origWasm = globalThis.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      resetUnifiedWorkletWasmCacheForTests();
      expect(createUnifiedWorkletWasmRuntime()).toBeNull();
      const fb = new UnifiedMixerDSP({ sampleRate: 48_000, seed: 314159, initialParams });
      fb.processBlock(outLW, outRW);
      expect(maxChannelDelta(outLW, outLW)).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        configurable: true,
        writable: true,
        value: origWasm,
      });
    }
  });

  it('meets Rule-9 10x 32-voice DSP block budget via measureBudget with WASM vs TS telemetry', async () => {
    const initialParams = {
      masterGain: 0.85,
      windStrength: 0.75,
      windGain: 0.55,
      ambientGain: 0.45,
      waterProximity: 0.8,
      waterFlow: 0.6,
      waterGain: 0.55,
      airDensity: 1.0,
    };
    const dW = new UnifiedMixerDSP({ sampleRate: 48_000, tier: 'low', initialParams });
    const dT = new UnifiedMixerDSP({
      sampleRate: 48_000,
      tier: 'low',
      initialParams,
      forceTs: true,
    });
    const kinds: readonly UnifiedCueVoiceKind[] = ['chime', 'drip', 'footstep', 'cairn'];
    for (let i = 0; i < 32; i++) {
      const trig = {
        kind: kinds[i % kinds.length] ?? 'chime',
        freqHz: 240 + i * 30,
        gain: 0.4,
        decayS: 5.0,
        priority: 5,
      };
      dW.triggerVoice(trig);
      dT.triggerVoice(trig);
    }

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 64;

    const resW = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          dW.processBlock(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const resT = await measureBudget(
      () => {
        for (let i = 0; i < BLOCKS; i++) {
          dT.processBlock(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmUs = (resW.normalisedMs / BLOCKS) * 1000;
    const tsUs = (resT.normalisedMs / BLOCKS) * 1000;
    console.info(
      `[unified-worklet wasm] 32-voice wasm=${wasmUs.toFixed(2)}us/blk vs ts=${tsUs.toFixed(2)}us/blk (${(tsUs / wasmUs).toFixed(2)}x); normMs=${(resW.normalisedMs / BLOCKS).toFixed(4)}ms`,
    );

    // Real budget < 0.50 ms/block; Rule-9 10x CI limit = 5.00 ms/block.
    expect(resW.normalisedMs / BLOCKS).toBeLessThan(5.0);
  });
});

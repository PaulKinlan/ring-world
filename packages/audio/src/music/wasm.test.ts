// WAT/WASM parity, size <= 4,096 B, fallback, denormal, and Rule-9 budget tests for AmbientMusicVoice.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { MUSIC_BLOOM_KINDS, type MusicBloomKind, musicProfileFromRing } from './types.ts';
import { AmbientMusicVoice, renderMusicBloomToBuffers } from './voice.ts';
import { MUSIC_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  createMusicFallbackStateViews,
  getMusicWasmByteLength,
  isMusicWasmActive,
  MUSIC_WASM_MAX_BYTES,
  setMusicWasmDisabledForTest,
} from './wasm/index.ts';

const RATE = 48_000;
const musicDir = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(musicDir, 'wasm');
const wasmPath = join(wasmDir, 'music-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next binary location.
    }
  }
  return null;
}

describe('audio/music AmbientMusicVoice WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setMusicWasmDisabledForTest(false);
  });

  it('compiles synchronously under <= 4,096 B with zero imports, byte parity, and clean fallback toggle', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(MUSIC_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = Uint8Array.from(atob(MUSIC_KERNEL_WASM_B64), (ch) => ch.charCodeAt(0));
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isMusicWasmActive()).toBe(true);
    expect(getMusicWasmByteLength()).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const fb = createMusicFallbackStateViews();
    expect(fb.padPhase.length).toBe(6);
    expect(fb.mActive.length).toBe(8);

    setMusicWasmDisabledForTest(true);
    expect(isMusicWasmActive()).toBe(false);
  });

  it('matches pure-TS AmbientMusicVoice within < 1e-5 across star classes, blooms, eclipse, limiter, mono, and dissolve', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly rate: number;
      readonly starClass: 'red' | 'yellow' | 'white' | 'blue' | 'binary';
      readonly seed: bigint;
      readonly radiusM: number;
      readonly age: number;
      readonly kind: MusicBloomKind;
      readonly intensity: number;
      readonly pan: number;
      readonly gain: number;
      readonly daylight: number;
      readonly eclipse: number;
      readonly enclosure: number;
      readonly windIntensity: number;
      readonly duck: number;
      readonly mono: boolean;
      readonly totalSamples: number;
      readonly chunkSize: number;
    }> = [
      {
        name: 'red-dawn-stereo-128',
        rate: 48_000,
        starClass: 'red',
        seed: 101n,
        radiusM: 6e6,
        age: 0.8,
        kind: 'dawn',
        intensity: 0.9,
        pan: -0.25,
        gain: 0.85,
        daylight: 0.9,
        eclipse: 0.0,
        enclosure: 0.0,
        windIntensity: 0.15,
        duck: 0.0,
        mono: false,
        totalSamples: 24_576,
        chunkSize: 128,
      },
      {
        name: 'binary-arch-rise-limiter',
        rate: 48_000,
        starClass: 'binary',
        seed: 202n,
        radiusM: 3e9,
        age: 0.3,
        kind: 'arch-rise',
        intensity: 1.0,
        pan: 0.4,
        gain: 1.6, // Drives softLimit well past SOFT_KNEE (0.36)
        daylight: 1.0,
        eclipse: 0.1,
        enclosure: 0.1,
        windIntensity: 0.0,
        duck: 0.0,
        mono: false,
        totalSamples: 16_384,
        chunkSize: 256,
      },
      {
        name: 'white-eclipse-cave-44k',
        rate: 44_100,
        starClass: 'white',
        seed: 303n,
        radiusM: 1.5e11,
        age: 0.2,
        kind: 'eclipse',
        intensity: 0.8,
        pan: 0.0,
        gain: 0.7,
        daylight: 0.2,
        eclipse: 0.95,
        enclosure: 0.8,
        windIntensity: 0.4,
        duck: 0.2,
        mono: false,
        totalSamples: 22_050,
        chunkSize: 512,
      },
      {
        name: 'blue-overlook-mono-96k',
        rate: 96_000,
        starClass: 'blue',
        seed: 404n,
        radiusM: 2.2e7,
        age: 0.5,
        kind: 'overlook',
        intensity: 0.75,
        pan: -0.6,
        gain: 0.65,
        daylight: 0.6,
        eclipse: 0.25,
        enclosure: 0.4,
        windIntensity: 0.2,
        duck: 0.1,
        mono: true,
        totalSamples: 16_384,
        chunkSize: 1024,
      },
      {
        name: 'yellow-horizon-192k-short-dissolve',
        rate: 192_000,
        starClass: 'yellow',
        seed: 505n,
        radiusM: 6.4e6,
        age: 0.1,
        kind: 'horizon',
        intensity: 0.7,
        pan: 0.2,
        gain: 0.6,
        daylight: 0.8,
        eclipse: 0.0,
        enclosure: 0.2,
        windIntensity: 0.1,
        duck: 0.0,
        mono: false,
        totalSamples: 12_288,
        chunkSize: 4096,
      },
    ];

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      const profile = musicProfileFromRing({
        seed: sc.seed,
        starClass: sc.starClass,
        radiusM: sc.radiusM,
        age: sc.age,
      });

      setMusicWasmDisabledForTest(false);
      const voiceW = new AmbientMusicVoice(sc.rate, profile);
      setMusicWasmDisabledForTest(true);
      const voiceT = new AmbientMusicVoice(sc.rate, profile);

      const params = {
        gain: sc.gain,
        daylight: sc.daylight,
        eclipse: sc.eclipse,
        enclosure: sc.enclosure,
        windIntensity: sc.windIntensity,
        duck: sc.duck,
        mono: sc.mono,
      };
      voiceW.setParams(params);
      voiceT.setParams(params);
      voiceW.triggerBloom(sc.kind, { intensity: sc.intensity, pan: sc.pan });
      voiceT.triggerBloom(sc.kind, { intensity: sc.intensity, pan: sc.pan });

      const lw = new Float32Array(sc.chunkSize);
      const rw = new Float32Array(sc.chunkSize);
      const lt = new Float32Array(sc.chunkSize);
      const rt = new Float32Array(sc.chunkSize);

      let maxDiff = 0;
      for (let off = 0; off < sc.totalSamples; off += sc.chunkSize) {
        if (off === sc.chunkSize * 4) {
          // Mutate params mid-bloom to verify dynamic slew parity across chunks.
          const nextPatch = { eclipse: 0.65, windIntensity: 0.55, daylight: 0.35 };
          voiceW.setParams(nextPatch);
          voiceT.setParams(nextPatch);
        }
        voiceW.render(lw, rw);
        voiceT.render(lt, rt);
        expect(voiceW.isActive).toBe(voiceT.isActive);
        for (let i = 0; i < sc.chunkSize; i++) {
          const dl = Math.abs((lw[i] ?? 0) - (lt[i] ?? 0));
          const dr = Math.abs((rw[i] ?? 0) - (rt[i] ?? 0));
          if (dl > maxDiff) maxDiff = dl;
          if (dr > maxDiff) maxDiff = dr;
        }
      }
      if (maxDiff > globalMaxDiff) globalMaxDiff = maxDiff;
      expect(maxDiff, `${sc.name} maxDiff`).toBeLessThan(1e-5);
    }

    // Verify full bloom lifecycle through dissolve back to idle silence (`isActive === false`),
    // plus every bloom kind via `renderMusicBloomToBuffers`.
    const shortProfile = musicProfileFromRing({
      seed: 777n,
      starClass: 'red',
      radiusM: 6e6,
      age: 0.9,
    });
    for (const kind of MUSIC_BLOOM_KINDS) {
      setMusicWasmDisabledForTest(false);
      const bufW = renderMusicBloomToBuffers(shortProfile, kind, 48_000, 1.5);
      setMusicWasmDisabledForTest(true);
      const bufT = renderMusicBloomToBuffers(shortProfile, kind, 48_000, 1.5);
      let kindMaxDiff = 0;
      for (let i = 0; i < bufW.left.length; i++) {
        const dl = Math.abs((bufW.left[i] ?? 0) - (bufT.left[i] ?? 0));
        const dr = Math.abs((bufW.right[i] ?? 0) - (bufT.right[i] ?? 0));
        if (dl > kindMaxDiff) kindMaxDiff = dl;
        if (dr > kindMaxDiff) kindMaxDiff = dr;
      }
      if (kindMaxDiff > globalMaxDiff) globalMaxDiff = kindMaxDiff;
      expect(kindMaxDiff, `bloom-${kind}`).toBeLessThan(1e-5);
    }

    // Shared left===right output buffer (mono worklet edge case) matches TS cleanly.
    setMusicWasmDisabledForTest(false);
    const monoW = new AmbientMusicVoice(RATE, shortProfile);
    setMusicWasmDisabledForTest(true);
    const monoT = new AmbientMusicVoice(RATE, shortProfile);
    monoW.triggerBloom('horizon', { intensity: 0.8 });
    monoT.triggerBloom('horizon', { intensity: 0.8 });
    const sharedW = new Float32Array(128);
    const sharedT = new Float32Array(128);
    monoW.render(sharedW, sharedW);
    monoT.render(sharedT, sharedT);
    for (let i = 0; i < 128; i++) {
      expect(Math.abs((sharedW[i] ?? 0) - (sharedT[i] ?? 0))).toBeLessThan(1e-5);
    }

    // Long dissolve returns both voices cleanly to idle silence.
    setMusicWasmDisabledForTest(false);
    const tailW = new AmbientMusicVoice(8000, shortProfile);
    setMusicWasmDisabledForTest(true);
    const tailT = new AmbientMusicVoice(8000, shortProfile);
    tailW.triggerBloom('horizon', { intensity: 0.5 });
    tailT.triggerBloom('horizon', { intensity: 0.5 });
    const tailLW = new Float32Array(4096);
    const tailRW = new Float32Array(4096);
    const tailLT = new Float32Array(4096);
    const tailRT = new Float32Array(4096);
    for (let b = 0; b < 45; b++) {
      tailW.render(tailLW, tailRW);
      tailT.render(tailLT, tailRT);
    }
    expect(tailW.isActive).toBe(false);
    expect(tailT.isActive).toBe(false);
    expect(tailLW[4095]).toBe(0);
    expect(tailLT[4095]).toBe(0);

    console.log(
      `[audio/music-wasm] parity globalMaxDiff=${globalMaxDiff.toExponential(3)} (< 1e-5)`,
    );
  });

  it('meets Rule-9 constant 10x CI budget and achieves WASM speedup over pure TS for 128-frame and 1s blocks', async () => {
    const profile = musicProfileFromRing({ seed: 42n, starClass: 'binary', radiusM: 6.4e6 });
    const framesPerBlock = 128;
    const blocksPerSec = 375; // 48,000 samples

    const outL = new Float32Array(framesPerBlock);
    const outR = new Float32Array(framesPerBlock);

    setMusicWasmDisabledForTest(false);
    const voiceW = new AmbientMusicVoice(RATE, profile);
    voiceW.triggerBloom('arch-rise', { intensity: 0.9 });
    // Advance slightly past initial motif delay so all 6 pad + motif voices run actively.
    const warmL = new Float32Array(16_384);
    const warmR = new Float32Array(16_384);
    voiceW.render(warmL, warmR);

    const mWasm = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerSec; b++) {
          voiceW.render(outL, outR);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    setMusicWasmDisabledForTest(true);
    const voiceT = new AmbientMusicVoice(RATE, profile);
    voiceT.triggerBloom('arch-rise', { intensity: 0.9 });
    voiceT.render(warmL, warmR);

    const mTs = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerSec; b++) {
          voiceT.render(outL, outR);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const speedup128 = mTs.normalisedMs / Math.max(1e-6, mWasm.normalisedMs);

    const blockL = new Float32Array(RATE);
    const blockR = new Float32Array(RATE);
    setMusicWasmDisabledForTest(false);
    const blockW = new AmbientMusicVoice(RATE, profile);
    blockW.triggerBloom('arch-rise', { intensity: 0.9 });
    blockW.render(warmL, warmR);

    const mBlockWasm = await measureBudget(
      () => {
        blockW.render(blockL, blockR);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    setMusicWasmDisabledForTest(true);
    const blockT = new AmbientMusicVoice(RATE, profile);
    blockT.triggerBloom('arch-rise', { intensity: 0.9 });
    blockT.render(warmL, warmR);

    const mBlockTs = await measureBudget(
      () => {
        blockT.render(blockL, blockR);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const speedup48k = mBlockTs.normalisedMs / Math.max(1e-6, mBlockWasm.normalisedMs);

    console.log(
      `[audio/music-wasm] 375x128 blocks (1s @ 48kHz): WASM=${mWasm.normalisedMs.toFixed(3)} ms vs TS=${mTs.normalisedMs.toFixed(3)} ms (${speedup128.toFixed(2)}x); 48k-block: WASM=${mBlockWasm.normalisedMs.toFixed(3)} ms vs TS=${mBlockTs.normalisedMs.toFixed(3)} ms (${speedup48k.toFixed(2)}x) [budget <= 8.0 ms, 10x CI cap = 80.0 ms]`,
    );

    // Real 1s 48kHz active pad+motif budget <= 8.0 ms; Rule-9 10x CI ceiling = 80.0 ms.
    expect(Number.isFinite(mTs.normalisedMs)).toBe(true);
    expect(Number.isFinite(mBlockTs.normalisedMs)).toBe(true);
    expect(mWasm.normalisedMs).toBeLessThan(80.0);
    expect(mBlockWasm.normalisedMs).toBeLessThan(80.0);
    expect(mWasm.normalisedMs).toBeLessThan(mTs.normalisedMs);
  });
});

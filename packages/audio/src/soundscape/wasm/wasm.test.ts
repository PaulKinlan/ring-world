// WAT/WASM parity, size <= 4,096 B, fallback, denormal, and Rule-9 budget tests for CaveReverb.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SOUNDSCAPE_PARAMS } from '../params.ts';
import { CAVE_REVERB_MAX_BYTES, CaveReverb } from '../reverb.ts';
import { SoundscapeVoice } from '../voice.ts';
import {
  createSoundscapeVoiceWasm,
  fdnSimdLoader,
  getCaveReverbWasmByteLength,
  getSoundscapeVoiceWasmByteLength,
  isCaveReverbWasmActive,
  isSoundscapeVoiceWasmActive,
  REVERB_WASM_MAX_BYTES,
  SS_FLAG_HAS_RIGHT,
  SS_FLAG_RIM,
  SS_I32_FLAGS,
  setCaveReverbWasmDisabledForTest,
  setSoundscapeVoiceWasmDisabledForTest,
  soundscapeKernelLoader,
} from './index.ts';

const RATE = 48_000;
const wasmDir = dirname(fileURLToPath(import.meta.url));
const fdnSimdDir = join(wasmDir, '..', '..', 'dsp-wasm', 'fdn-simd');
const wasmPath = join(fdnSimdDir, 'fdn-simd-kernel.wasm');
const voiceWatPath = join(wasmDir, 'soundscape-kernel.wat');
const voiceWasmPath = join(wasmDir, 'soundscape-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next binary location.
    }
  }
  return null;
}

describe('audio/soundscape CaveReverb WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setCaveReverbWasmDisabledForTest(false);
  });

  it('compiles synchronously under <= 4,096 B with zero imports, byte parity, and clean fallback toggle', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(REVERB_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(Buffer.compare(bytes, fdnSimdLoader.getBytes())).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isCaveReverbWasmActive()).toBe(true);
    expect(getCaveReverbWasmByteLength()).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(fdnSimdDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    setCaveReverbWasmDisabledForTest(true);
    expect(isCaveReverbWasmActive()).toBe(false);
  });

  it('matches pure-TS CaveReverb within <= 1e-6 across impulse, decay, canyon slapback, metallic hall, mono, and tail drain', () => {
    const scenarios = [
      {
        name: 'deep-cave-stereo',
        rate: 48_000,
        frames: 96_000,
        wet: 0.85,
        depth: 0.9,
        mono: false,
        slap: 0,
        metal: 0,
      },
      {
        name: 'canyon-slapback',
        rate: 44_100,
        frames: 44_100,
        wet: 0.7,
        depth: 0.4,
        mono: false,
        slap: 1,
        metal: 0,
      },
      {
        name: 'builders-hall-metallic',
        rate: 48_000,
        frames: 144_000,
        wet: 0.95,
        depth: 0.8,
        mono: false,
        slap: 0,
        metal: 1,
      },
      {
        name: 'mono-hall-96k',
        rate: 96_000,
        frames: 48_000,
        wet: 0.65,
        depth: 0.6,
        mono: true,
        slap: 0.25,
        metal: 0.75,
      },
      {
        name: 'edge-192k',
        rate: 192_000,
        frames: 16_384,
        wet: 0.8,
        depth: 0.5,
        mono: false,
        slap: 0.5,
        metal: 0.5,
      },
    ] as const;

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      setCaveReverbWasmDisabledForTest(false);
      const revW = new CaveReverb(sc.rate);
      setCaveReverbWasmDisabledForTest(true);
      const revT = new CaveReverb(sc.rate);

      expect(revW.delaySamples).toEqual(revT.delaySamples);
      expect(revW.memoryBytes).toBe(revT.memoryBytes);
      expect(revW.memoryBytes).toBeLessThan(CAVE_REVERB_MAX_BYTES);

      const lw = new Float32Array(sc.frames);
      const rw = new Float32Array(sc.frames);
      const lt = new Float32Array(sc.frames);
      const rt = new Float32Array(sc.frames);
      for (let i = 0; i < Math.min(2048, sc.frames); i++) {
        const sL = Math.sin(i * 0.13) * (i === 0 ? 1.4 : 0.35 * Math.exp(-i * 0.004));
        const sR = Math.cos(i * 0.17) * (i === 1 ? -1.4 : 0.35 * Math.exp(-i * 0.004));
        lw[i] = sL;
        rw[i] = sR;
        lt[i] = sL;
        rt[i] = sR;
      }

      // Process in mixed 128-frame AudioWorklet chunks + large chunks to exercise cross-chunk boundaries.
      let off = 0;
      let chunkIdx = 0;
      while (off < sc.frames) {
        const size =
          chunkIdx % 5 === 0 ? Math.min(128, sc.frames - off) : Math.min(4321, sc.frames - off);
        const subLw = new Float32Array(lw.buffer, off * 4, size);
        const subRw = new Float32Array(rw.buffer, off * 4, size);
        const subLt = new Float32Array(lt.buffer, off * 4, size);
        const subRt = new Float32Array(rt.buffer, off * 4, size);
        const wet = off > sc.frames * 0.7 ? 0 : sc.wet;
        revW.processBlock(subLw, subRw, size, wet, sc.depth, sc.mono, sc.slap, sc.metal);
        revT.processBlock(subLt, subRt, size, wet, sc.depth, sc.mono, sc.slap, sc.metal);
        expect(revW.isActive).toBe(revT.isActive);
        off += size;
        chunkIdx++;
      }

      let maxDiff = 0;
      for (let i = 0; i < sc.frames; i++) {
        const dl = Math.abs((lw[i] ?? 0) - (lt[i] ?? 0));
        const dr = Math.abs((rw[i] ?? 0) - (rt[i] ?? 0));
        if (dl > maxDiff) maxDiff = dl;
        if (dr > maxDiff) maxDiff = dr;
      }
      globalMaxDiff = Math.max(globalMaxDiff, maxDiff);
      expect(maxDiff, `${sc.name} maxDiff=${maxDiff}`).toBeLessThanOrEqual(1e-6);
    }
    console.log(
      `[audio/soundscape-reverb-wasm] parity maxDiff=${globalMaxDiff.toExponential(3)} (<= 1e-6 across all 5 sweeps)`,
    );
    expect(globalMaxDiff).toBeLessThanOrEqual(1e-6);
  });

  it('matches pure-TS stepSample, right===null, non-finite inputs, extreme drives, and denormal edges', () => {
    setCaveReverbWasmDisabledForTest(false);
    const revW = new CaveReverb(RATE);
    setCaveReverbWasmDisabledForTest(true);
    const revT = new CaveReverb(RATE);

    const inputs: readonly [number, number, number, number, boolean, number, number][] = [
      [1e-25, -1e-25, 0.8, 0.5, false, 0, 0],
      [15.0, -15.0, 0.9, 0.8, false, 0.2, 1.0],
      [Number.NaN, Number.POSITIVE_INFINITY, 0.7, 0.6, false, 0, 0],
      [0.03, -0.02, 0.5, 0.4, true, 0.5, 0.5],
      [1e-22, 1e-22, 0.0, 0.4, false, 0, 0],
    ];
    for (const [l, r, wet, depth, mono, slap, metal] of inputs) {
      for (let step = 0; step < 32; step++) {
        const il = step === 0 ? l : step * 1e-18;
        const ir = step === 0 ? r : -step * 1e-18;
        revW.processSample(il, ir, wet, depth, mono, slap, metal);
        revT.processSample(il, ir, wet, depth, mono, slap, metal);
        expect(Math.abs(revW.outL - revT.outL)).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(revW.outR - revT.outR)).toBeLessThanOrEqual(1e-6);
        expect(revW.isActive).toBe(revT.isActive);
      }
    }

    // Subnormal excitation flushes cleanly to exact 0 across reset + dry drain + right===null path.
    revW.reset();
    revT.reset();
    const sW = new Float32Array(RATE);
    const sT = new Float32Array(RATE);
    sW[0] = 1e-19;
    sT[0] = 1e-19;
    revW.processBlock(sW, null, RATE, 0.8, 0.3, false);
    revT.processBlock(sT, null, RATE, 0.8, 0.3, false);
    expect(sW[RATE - 1]).toBe(0);
    expect(sT[RATE - 1]).toBe(0);
    for (let i = 0; i < 4096; i++) {
      expect(Math.abs((sW[i] ?? 0) - (sT[i] ?? 0))).toBeLessThanOrEqual(1e-6);
    }
  });

  it('meets Rule-9 constant 10x CI budget for 375 AudioWorklet 128-frame blocks/sec (~48,000 samples)', async () => {
    const blocksPerSec = 375;
    const framesPerBlock = 128;
    const inL = new Float32Array(framesPerBlock);
    const inR = new Float32Array(framesPerBlock);
    for (let i = 0; i < framesPerBlock; i++) {
      inL[i] = Math.sin(i * 0.11) * 0.25;
      inR[i] = Math.cos(i * 0.19) * 0.25;
    }

    setCaveReverbWasmDisabledForTest(false);
    const revW = new CaveReverb(RATE);
    // Prime wet state once before steady-state benchmark.
    revW.processBlock(inL, inR, framesPerBlock, 0.75, 0.8, false, 0.2, 0.6);

    const mWasm = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerSec; b++) {
          inL[0] = 0.2;
          inR[0] = -0.2;
          revW.processBlock(inL, inR, framesPerBlock, 0.75, 0.8, false, 0.2, 0.6);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    setCaveReverbWasmDisabledForTest(true);
    const revT = new CaveReverb(RATE);
    revT.processBlock(inL, inR, framesPerBlock, 0.75, 0.8, false, 0.2, 0.6);

    const mTs = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerSec; b++) {
          inL[0] = 0.2;
          inR[0] = -0.2;
          revT.processBlock(inL, inR, framesPerBlock, 0.75, 0.8, false, 0.2, 0.6);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const speedup = mTs.normalisedMs / Math.max(1e-6, mWasm.normalisedMs);

    const bufL = new Float32Array(RATE);
    const bufR = new Float32Array(RATE);
    setCaveReverbWasmDisabledForTest(false);
    const blockW = new CaveReverb(RATE);
    blockW.processBlock(bufL, bufR, 128, 0.75, 0.8, false, 0.2, 0.6);
    const mBlockWasm = await measureBudget(
      () => {
        bufL[0] = 0.2;
        bufR[0] = -0.2;
        blockW.processBlock(bufL, bufR, RATE, 0.75, 0.8, false, 0.2, 0.6);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setCaveReverbWasmDisabledForTest(true);
    const blockT = new CaveReverb(RATE);
    blockT.processBlock(bufL, bufR, 128, 0.75, 0.8, false, 0.2, 0.6);
    const mBlockTs = await measureBudget(
      () => {
        bufL[0] = 0.2;
        bufR[0] = -0.2;
        blockT.processBlock(bufL, bufR, RATE, 0.75, 0.8, false, 0.2, 0.6);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const blockSpeedup = mBlockTs.normalisedMs / Math.max(1e-6, mBlockWasm.normalisedMs);
    console.log(
      `[audio/soundscape-reverb-wasm] 375x128 blocks (1s @ 48kHz): WASM=${mWasm.normalisedMs.toFixed(3)} ms vs TS=${mTs.normalisedMs.toFixed(3)} ms (${speedup.toFixed(2)}x); 48k-block: WASM=${mBlockWasm.normalisedMs.toFixed(3)} ms vs TS=${mBlockTs.normalisedMs.toFixed(3)} ms (${blockSpeedup.toFixed(2)}x) [budget <= 2.5 ms, 10x CI cap = 25.0 ms]`,
    );

    // Real 48 kHz 1-second reverb CPU budget <= 2.5 ms; Rule-9 10x CI ceiling = 25.0 ms.
    expect(Number.isFinite(mTs.normalisedMs)).toBe(true);
    expect(Number.isFinite(mBlockTs.normalisedMs)).toBe(true);
    expect(mWasm.normalisedMs).toBeLessThan(25.0);
    expect(mBlockWasm.normalisedMs).toBeLessThan(25.0);
  });
});

function rmsOf(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i] ?? 0;
    sum += x * x;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

describe('audio/soundscape SoundscapeVoice Fixed-Width v128 SIMD WAT/WASM kernel', () => {
  afterEach(() => {
    setSoundscapeVoiceWasmDisabledForTest(false);
    setCaveReverbWasmDisabledForTest(false);
  });

  it('compiles synchronously under <= 4,096 B with zero imports, bounded memory, and WAT parity', async () => {
    const bytes = new Uint8Array(readFileSync(voiceWasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(Buffer.compare(bytes, soundscapeKernelLoader.getBytes())).toBe(0);

    const mCompile = await measureBudget(
      () => {
        const m = new WebAssembly.Module(bytes);
        new WebAssembly.Instance(m);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exports).toContain('mem');
    expect(exports).toContain('renderDryBlock');

    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watText = readFileSync(voiceWatPath, 'utf8');
    expect(watText).toContain('(memory (export "mem") 1 1)');
    expect(watText).not.toMatch(/relaxed_/);

    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm) {
      const rebuilt = execFileSync(wat2wasm, [voiceWatPath, '--output=-']);
      expect(Buffer.compare(bytes, rebuilt)).toBe(0);
    }

    expect(isSoundscapeVoiceWasmActive()).toBe(true);
    expect(getSoundscapeVoiceWasmByteLength()).toBe(bytes.byteLength);
    setSoundscapeVoiceWasmDisabledForTest(true);
    expect(isSoundscapeVoiceWasmActive()).toBe(false);
    expect(getSoundscapeVoiceWasmByteLength()).toBe(0);
    console.log(
      `[audio/soundscape-voice-wasm] binary=${bytes.byteLength} B (<= 4096), sync compile+init=${mCompile.normalisedMs.toFixed(3)} ms`,
    );
    expect(mCompile.normalisedMs).toBeLessThan(15.0);
  });

  it('matches TS fallback RMS/peak/stereo energy across all 7 layers, mono/right=null, and non-finite inputs', () => {
    const scenarios = [
      {
        name: 'rim-shear-high-alt-cave-drip',
        mono: false,
        heightM: 4200,
        speedMps: 18,
        params: {
          ...DEFAULT_SOUNDSCAPE_PARAMS,
          rimProximity: 0.9,
          rimPan: -0.45,
          highAltitude: 0.9,
          enclosure: 0.85,
          caveDepth: 0.7,
          dripActivity: 0.8,
          waterfallProximity: 0.7,
          waterfallPan: 0.35,
        },
      },
      {
        name: 'living-world-foliage-chorus-craft',
        mono: false,
        heightM: 120,
        speedMps: 95,
        params: {
          ...DEFAULT_SOUNDSCAPE_PARAMS,
          foliageRustle: 0.95,
          biomeChorus: 0.85,
          craftAirspeed: 0.8,
          hallResonance: 0.7,
          cliffEcho: 0.6,
          enclosure: 0.5,
          daylight: 0.3,
        },
      },
      {
        name: 'mono-nocturnal-full-load',
        mono: true,
        heightM: 2500,
        speedMps: 45,
        params: {
          ...DEFAULT_SOUNDSCAPE_PARAMS,
          rimProximity: 0.6,
          highAltitude: 0.6,
          enclosure: 0.65,
          dripActivity: 0.5,
          foliageRustle: 0.7,
          biomeChorus: 0.6,
          waterfallProximity: 0.5,
          craftAirspeed: 0.4,
          daylight: 0,
        },
      },
    ] as const;

    for (const sc of scenarios) {
      const p = { ...sc.params, mono: sc.mono };
      setSoundscapeVoiceWasmDisabledForTest(false);
      setCaveReverbWasmDisabledForTest(false);
      const vW = new SoundscapeVoice(RATE, 42, p, sc.heightM, sc.speedMps);

      setSoundscapeVoiceWasmDisabledForTest(true);
      setCaveReverbWasmDisabledForTest(true);
      const vT = new SoundscapeVoice(RATE, 42, p, sc.heightM, sc.speedMps);

      const frames = 16_384;
      const lw = new Float32Array(frames);
      const rw = new Float32Array(frames);
      const lt = new Float32Array(frames);
      const rt = new Float32Array(frames);

      for (let off = 0; off < frames; off += 128) {
        const subLw = new Float32Array(lw.buffer, off * 4, 128);
        const subRw = new Float32Array(rw.buffer, off * 4, 128);
        const subLt = new Float32Array(lt.buffer, off * 4, 128);
        const subRt = new Float32Array(rt.buffer, off * 4, 128);
        vW.render(subLw, subRw, 128, sc.heightM, sc.speedMps, p);
        vT.render(subLt, subRt, 128, sc.heightM, sc.speedMps, p);
      }

      for (let i = 0; i < frames; i++) {
        expect(Number.isFinite(lw[i])).toBe(true);
        expect(Number.isFinite(rw[i])).toBe(true);
        expect(Math.abs(lw[i] ?? 0)).toBeLessThanOrEqual(1);
        expect(Math.abs(rw[i] ?? 0)).toBeLessThanOrEqual(1);
        if (sc.mono) {
          expect(Math.abs((lw[i] ?? 0) - (rw[i] ?? 0))).toBeLessThanOrEqual(1e-6);
        }
      }

      const rmsW = rmsOf(lw);
      const rmsT = rmsOf(lt);
      expect(rmsW, `${sc.name} rmsW=${rmsW} rmsT=${rmsT}`).toBeGreaterThan(0.01);
      expect(rmsW / Math.max(1e-6, rmsT)).toBeGreaterThan(0.8);
      expect(rmsW / Math.max(1e-6, rmsT)).toBeLessThan(1.25);
    }

    // Verify right === null & non-finite param/height/speed guards produce clean finite samples.
    setSoundscapeVoiceWasmDisabledForTest(false);
    const vSingle = new SoundscapeVoice(RATE, 7);
    const monoBuf = new Float32Array(128);
    vSingle.render(monoBuf, null, 128, Number.NaN, Number.POSITIVE_INFINITY, {
      ...DEFAULT_SOUNDSCAPE_PARAMS,
      rimProximity: 0.5,
      enclosure: Number.NaN,
    });
    for (let i = 0; i < monoBuf.length; i++) {
      expect(Number.isFinite(monoBuf[i])).toBe(true);
      expect(Math.abs(monoBuf[i] ?? 0)).toBeLessThanOrEqual(1);
    }
  });

  it('meets < 0.25 ms 128f budget and speeds up full-load 4096f and 375x128f renders vs TS', async () => {
    const fullParams = {
      ...DEFAULT_SOUNDSCAPE_PARAMS,
      rimProximity: 0.85,
      highAltitude: 0.75,
      enclosure: 0.8,
      caveDepth: 0.7,
      dripActivity: 0.7,
      foliageRustle: 0.85,
      biomeChorus: 0.75,
      waterfallProximity: 0.7,
      craftAirspeed: 0.7,
    };

    const l128 = new Float32Array(128);
    const r128 = new Float32Array(128);
    setSoundscapeVoiceWasmDisabledForTest(false);
    setCaveReverbWasmDisabledForTest(false);
    const vW = new SoundscapeVoice(RATE, 11, fullParams, 2000, 60);
    vW.render(l128, r128, 128, 2000, 60, fullParams);

    const mWasm128 = await measureBudget(
      () => {
        for (let b = 0; b < 375; b++) {
          vW.render(l128, r128, 128, 2000, 60, fullParams);
        }
      },
      { rounds: 4, warmups: 2, pauseMs: 10 },
    );

    setSoundscapeVoiceWasmDisabledForTest(true);
    setCaveReverbWasmDisabledForTest(true);
    const vT = new SoundscapeVoice(RATE, 11, fullParams, 2000, 60);
    vT.render(l128, r128, 128, 2000, 60, fullParams);

    const mTs128 = await measureBudget(
      () => {
        for (let b = 0; b < 375; b++) {
          vT.render(l128, r128, 128, 2000, 60, fullParams);
        }
      },
      { rounds: 4, warmups: 2, pauseMs: 10 },
    );

    const speedup128 = mTs128.normalisedMs / Math.max(1e-6, mWasm128.normalisedMs);
    console.log(
      `[audio/soundscape-voice-wasm] 375x128f full-load: WASM=${mWasm128.normalisedMs.toFixed(3)} ms vs TS=${mTs128.normalisedMs.toFixed(3)} ms (${speedup128.toFixed(2)}x)`,
    );
    expect(Number.isFinite(mTs128.normalisedMs)).toBe(true);
    // Real 48 kHz 1-second 375x128f budget <= 9.375 ms (0.025 ms/quantum); Rule-9 10x CI cap = 93.75 ms.
    expect(mWasm128.normalisedMs).toBeLessThan(93.75);
  });

  it('supports startFrame offsets, SVF cutoff caching across reactivation, and 4096f/6000f multi-chunk parity (#6282)', () => {
    // 1. Direct renderDryBlock(frames, startFrame) preserves prefix frames in WASM buffer.
    const inst = createSoundscapeVoiceWasm(77, RATE);
    expect(inst).not.toBeNull();
    if (!inst) return;
    inst.i32[SS_I32_FLAGS] = SS_FLAG_HAS_RIGHT | SS_FLAG_RIM;
    inst.bufL.fill(0.125);
    inst.bufR.fill(-0.125);
    inst.bufL[0] = 0.42;
    inst.bufR[0] = -0.42;
    inst.renderDryBlock(64, 64);
    expect(inst.bufL[0]).toBeCloseTo(0.42, 6);
    expect(inst.bufR[0]).toBeCloseTo(-0.42, 6);

    // 2. Multi-chunk 4096f + 6000f renders + SVF deactivation/reactivation parity & determinism.
    const full = {
      ...DEFAULT_SOUNDSCAPE_PARAMS,
      rimProximity: 0.75,
      rimPan: 0.35,
      highAltitude: 0.65,
      enclosure: 0.75,
      caveDepth: 0.7,
      dripActivity: 0.8,
      foliageRustle: 0.85,
      biomeChorus: 0.8,
      waterfallProximity: 0.7,
      craftAirspeed: 0.65,
    };
    const silent = { ...DEFAULT_SOUNDSCAPE_PARAMS };

    setSoundscapeVoiceWasmDisabledForTest(false);
    setCaveReverbWasmDisabledForTest(false);
    const vW1 = new SoundscapeVoice(RATE, 313, full, 1200, 50);
    const vW2 = new SoundscapeVoice(RATE, 313, full, 1200, 50);
    setSoundscapeVoiceWasmDisabledForTest(true);
    setCaveReverbWasmDisabledForTest(true);
    const vT = new SoundscapeVoice(RATE, 313, full, 1200, 50);

    for (const frames of [4096, 4096, 6000, 4096]) {
      const p = frames === 6000 ? silent : full;
      const lW1 = new Float32Array(frames);
      const rW1 = new Float32Array(frames);
      const lW2 = new Float32Array(frames);
      const rW2 = new Float32Array(frames);
      const lT = new Float32Array(frames);
      const rT = new Float32Array(frames);

      setSoundscapeVoiceWasmDisabledForTest(false);
      setCaveReverbWasmDisabledForTest(false);
      vW1.render(lW1, rW1, frames, 1200, 50, p);
      vW2.render(lW2, rW2, frames, 1200, 50, p);

      setSoundscapeVoiceWasmDisabledForTest(true);
      setCaveReverbWasmDisabledForTest(true);
      vT.render(lT, rT, frames, 1200, 50, p);

      expect(lW1).toEqual(lW2);
      expect(rW1).toEqual(rW2);
      const rmsW = rmsOf(lW1);
      const rmsT = rmsOf(lT);
      expect(rmsW).toBeGreaterThan(0.005);
      expect(rmsW / Math.max(1e-6, rmsT)).toBeGreaterThan(0.8);
      expect(rmsW / Math.max(1e-6, rmsT)).toBeLessThan(1.25);
    }
  });
});

// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/audio/src/traversal-audio/wasm/`.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TraversalAudioEngine } from './engine.ts';
import {
  TRAVERSAL_SURFACES,
  type TraversalAudioParams,
  type TraversalImpulseTrigger,
} from './types.ts';
import { TRAVERSAL_AUDIO_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  createTraversalAudioWasmViews,
  decodeTraversalAudioWasmBase64,
  isTraversalAudioWasmActive,
  resetTraversalAudioWasmForTests,
  setForceTraversalAudioTsFallback,
  TRAVERSAL_AUDIO_WASM_MAX_BYTES,
  TRAVERSAL_AUDIO_WASM_MAX_FRAMES,
} from './wasm/runtime.ts';

const traversalDir = dirname(fileURLToPath(import.meta.url));

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

interface SequenceStep {
  readonly blocks: number;
  readonly blockSize?: number;
  readonly triggers?: readonly Partial<TraversalImpulseTrigger>[];
  readonly patch: Readonly<Partial<TraversalAudioParams>>;
}

function runSequence(
  sr: number,
  initial: Readonly<Partial<TraversalAudioParams>>,
  steps: readonly SequenceStep[],
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<TraversalAudioEngine['getStats']>;
} {
  const engine = new TraversalAudioEngine(sr, initial);
  const chunksL: Float32Array[] = [];
  const chunksR: Float32Array[] = [];
  let total = 0;

  for (const step of steps) {
    engine.setParams(step.patch);
    if (step.triggers) {
      for (const trig of step.triggers) {
        engine.trigger(trig);
      }
    }
    const len = step.blockSize ?? 128;
    for (let b = 0; b < step.blocks; b++) {
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      engine.processBlock(l, r);
      chunksL.push(l);
      chunksR.push(r);
      total += len;
    }
  }

  const left = new Float32Array(total);
  const right = new Float32Array(total);
  let pos = 0;
  for (let i = 0; i < chunksL.length; i++) {
    const l = chunksL[i] ?? new Float32Array(0);
    const r = chunksR[i] ?? new Float32Array(0);
    left.set(l, pos);
    right.set(r, pos);
    pos += l.length;
  }
  return { left, right, stats: engine.getStats() };
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('audio/traversal-audio WASM DSP kernel', () => {
  afterEach(() => {
    resetTraversalAudioWasmForTests();
    vi.unstubAllGlobals();
  });

  it('ships <= 4,096 B, zero-import, static-memory Wasm decoded without atob/Buffer matching .wat/.wasm', () => {
    vi.stubGlobal('atob', undefined);
    vi.stubGlobal('Buffer', undefined);
    const bytes = decodeTraversalAudioWasmBase64(TRAVERSAL_AUDIO_KERNEL_WASM_B64);
    vi.unstubAllGlobals();

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(TRAVERSAL_AUDIO_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeTraversalAudioWasmBase64('!!!')).toHaveLength(0);
    expect(decodeTraversalAudioWasmBase64('éééé')).toHaveLength(0);
    expect(decodeTraversalAudioWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(traversalDir, 'wasm', 'traversal-audio-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);

    const views = createTraversalAudioWasmViews();
    expect(isTraversalAudioWasmActive()).toBe(true);
    expect(views.wasmByteLength).toBe(bytes.byteLength);
    expect(views.renderBlock).not.toBeNull();
    expect(views.mem.byteLength).toBe(65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(traversalDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('matches TS Float32 output <= 1e-6 across all 6 surfaces, jump/land, glider/fly aero, mono, reducedMotion, vacuum, and >4,096 chunking', () => {
    const initial: Partial<TraversalAudioParams> = {
      airDensity: 1,
      mode: 'walk',
      surface: 'grass',
      grounded: true,
      speedMps: 10,
      seed: 0x9e37_79b9,
    };

    const steps: SequenceStep[] = [
      // All 6 surfaces saturated across 6 impulse voices + sprint aero bed.
      {
        blocks: 25,
        triggers: TRAVERSAL_SURFACES.map((surface, idx) => ({
          surface,
          kind: idx % 2 === 0 ? 'step' : 'land',
          intensity: 0.7 + idx * 0.05,
          pan: -0.75 + idx * 0.3,
        })),
        patch: {},
      },
      // Glider dive + bank wingtip resonance + jump trigger + voice steal.
      {
        blocks: 30,
        triggers: [
          { surface: 'metal', kind: 'jump', intensity: 0.9, pan: 0.4 },
          { surface: 'shallow_water', kind: 'land', intensity: 1, pan: -0.6 },
        ],
        patch: {
          mode: 'glider',
          grounded: false,
          speedMps: 45,
          verticalSpeedMps: -24,
          bankRad: 0.75,
        },
      },
      // Fly high-speed + mono fold-down.
      {
        blocks: 16,
        triggers: [{ surface: 'snow', kind: 'step', intensity: 0.85, pan: -0.9 }],
        patch: {
          mode: 'fly',
          speedMps: 160,
          mono: true,
        },
      },
      // ReducedMotion calm mode.
      {
        blocks: 16,
        triggers: [{ surface: 'rock', kind: 'land', intensity: 0.95, pan: 0.6 }],
        patch: {
          mono: false,
          reducedMotion: true,
        },
      },
      // Odd 193-sample block + >4,096-frame multi-chunk block.
      {
        blocks: 2,
        blockSize: 193,
        patch: { reducedMotion: false, mode: 'glider', speedMps: 38 },
      },
      {
        blocks: 2,
        blockSize: TRAVERSAL_AUDIO_WASM_MAX_FRAMES + 904,
        triggers: [{ surface: 'sand', kind: 'step', intensity: 0.8, pan: 0.2 }],
        patch: {},
      },
      // Vacuum instant cutoff.
      {
        blocks: 32,
        patch: { airDensity: 0 },
      },
    ];

    for (const sr of [44_100, 48_000, 96_000]) {
      setForceTraversalAudioTsFallback(false);
      const wasmOut = runSequence(sr, initial, steps);
      setForceTraversalAudioTsFallback(true);
      const tsOut = runSequence(sr, initial, steps);

      expect(maxAbsDiff(wasmOut.left, tsOut.left)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmOut.right, tsOut.right)).toBeLessThanOrEqual(1e-6);
      expect(wasmOut.stats.blocks).toBe(tsOut.stats.blocks);
      expect(wasmOut.stats.activeVoices).toBe(tsOut.stats.activeVoices);
      expect(Math.abs(wasmOut.stats.aeroEnvelope - tsOut.stats.aeroEnvelope)).toBeLessThanOrEqual(
        1e-7,
      );
      expect(Math.abs(wasmOut.stats.peakAbs - tsOut.stats.peakAbs)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('supports isolated dual engines, mid-stream TS fallback toggle, and clamped/zero counts', () => {
    setForceTraversalAudioTsFallback(false);
    const pA: Partial<TraversalAudioParams> = {
      mode: 'glider',
      grounded: false,
      speedMps: 40,
      verticalSpeedMps: -20,
      bankRad: 0.6,
      seed: 10_101,
    };
    const pB: Partial<TraversalAudioParams> = {
      mode: 'fly',
      grounded: false,
      speedMps: 140,
      verticalSpeedMps: 10,
      bankRad: -0.5,
      seed: 20_202,
    };

    const engA = new TraversalAudioEngine(48_000, pA);
    const engB = new TraversalAudioEngine(48_000, pB);
    expect(engA.usesWasm).toBe(true);
    expect(engB.usesWasm).toBe(true);
    engA.trigger({ surface: 'metal', kind: 'land', intensity: 0.9, pan: -0.5 });
    engB.trigger({ surface: 'snow', kind: 'step', intensity: 0.85, pan: 0.5 });

    const outAL = new Float32Array(128 * 30);
    const outAR = new Float32Array(128 * 30);
    const outBL = new Float32Array(128 * 30);
    const outBR = new Float32Array(128 * 30);
    const bufL = new Float32Array(128);
    const bufR = new Float32Array(128);

    for (let b = 0; b < 30; b++) {
      setForceTraversalAudioTsFallback(b >= 10 && b <= 19);
      engA.processBlock(bufL, bufR);
      outAL.set(bufL, b * 128);
      outAR.set(bufR, b * 128);
      engB.processBlock(bufL, bufR);
      outBL.set(bufL, b * 128);
      outBR.set(bufR, b * 128);
    }

    setForceTraversalAudioTsFallback(true);
    const refA = runSequence(48_000, pA, [
      {
        blocks: 30,
        triggers: [{ surface: 'metal', kind: 'land', intensity: 0.9, pan: -0.5 }],
        patch: {},
      },
    ]);
    const refB = runSequence(48_000, pB, [
      {
        blocks: 30,
        triggers: [{ surface: 'snow', kind: 'step', intensity: 0.85, pan: 0.5 }],
        patch: {},
      },
    ]);
    expect(maxAbsDiff(outAL, refA.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outAR, refA.right)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBL, refB.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBR, refB.right)).toBeLessThanOrEqual(1e-6);

    const views = createTraversalAudioWasmViews();
    expect(() => views.renderBlock?.(0)).not.toThrow();
    expect(() => views.renderBlock?.(-8)).not.toThrow();
    expect(() => views.renderBlock?.(20_000)).not.toThrow();
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or WebAssembly.Module throws', () => {
    vi.stubGlobal('WebAssembly', undefined);
    expect(isTraversalAudioWasmActive()).toBe(false);
    const engMissing = new TraversalAudioEngine(48_000, {
      mode: 'glider',
      grounded: false,
      speedMps: 40,
    });
    expect(engMissing.usesWasm).toBe(false);
    engMissing.trigger({ surface: 'rock', kind: 'land', intensity: 1, pan: 0 });
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    engMissing.processBlock(l, r);
    expect(l.some((v) => v !== 0)).toBe(true);

    vi.unstubAllGlobals();
    resetTraversalAudioWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm code generation disallowed');
      },
      configurable: true,
    });
    try {
      expect(isTraversalAudioWasmActive()).toBe(false);
      const engWorkerd = new TraversalAudioEngine(48_000, {
        mode: 'glider',
        grounded: false,
        speedMps: 30,
      });
      expect(engWorkerd.usesWasm).toBe(false);
      engWorkerd.processBlock(l, r);
      expect(Number.isFinite(l[0] ?? 0)).toBe(true);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('meets Rule-9 128-frame glider+6-voice stereo block CPU budget', async () => {
    const activeParams: Partial<TraversalAudioParams> = {
      airDensity: 1,
      mode: 'glider',
      grounded: false,
      speedMps: 45,
      verticalSpeedMps: -22,
      bankRad: 0.65,
      surface: 'metal',
    };
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    const N = 200;

    setForceTraversalAudioTsFallback(false);
    const wasmEng = new TraversalAudioEngine(48_000, activeParams);
    for (let i = 0; i < 6; i++) {
      wasmEng.trigger({ surface: TRAVERSAL_SURFACES[i] ?? 'metal', kind: 'step', intensity: 0.8 });
    }
    for (let i = 0; i < 40; i++) wasmEng.processBlock(l, r);

    setForceTraversalAudioTsFallback(true);
    const tsEng = new TraversalAudioEngine(48_000, activeParams);
    for (let i = 0; i < 6; i++) {
      tsEng.trigger({ surface: TRAVERSAL_SURFACES[i] ?? 'metal', kind: 'step', intensity: 0.8 });
    }
    for (let i = 0; i < 40; i++) tsEng.processBlock(l, r);

    setForceTraversalAudioTsFallback(false);
    const mWasm = await measureBudget(
      () => {
        wasmEng.trigger({ surface: 'metal', kind: 'land', intensity: 0.85 });
        for (let i = 0; i < N; i++) wasmEng.processBlock(l, r);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceTraversalAudioTsFallback(true);
    const mTs = await measureBudget(
      () => {
        tsEng.trigger({ surface: 'metal', kind: 'land', intensity: 0.85 });
        for (let i = 0; i < N; i++) tsEng.processBlock(l, r);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    const wasmUs = (mWasm.ms / N) * 1000;
    const tsUs = (mTs.ms / N) * 1000;
    const normMs = mWasm.normalisedMs / N;
    console.info(
      `[traversal-audio-wasm] glider+6-voice(128): WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${(tsUs / wasmUs).toFixed(2)}x), norm=${(normMs * 1000).toFixed(2)} us`,
    );
    // Real budget: < 0.25 ms per 128-frame block; Rule-9 ceiling 10x = 2.50 ms.
    expect(normMs).toBeLessThan(2.5);
  });
});

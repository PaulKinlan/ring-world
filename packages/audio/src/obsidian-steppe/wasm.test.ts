// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, aliased-buffer autonomous-pan isolation, zero hot-loop allocations, dual-engine
// interleaving, mid-stream TS <-> WASM toggle, and Rule-9 budget tests for
// `packages/audio/src/obsidian-steppe/wasm/` (zero raw `performance.now()`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { ObsidianSteppeEngine } from './engine.ts';
import {
  OBSIDIAN_STEPPE_MODES,
  type ObsidianSteppeSampleInput,
  type ObsidianSteppeStats,
} from './types.ts';
import { AUDIO_OBSIDIAN_STEPPE_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeObsidianSteppeWasmBase64,
  getObsidianSteppeWasmBytes,
  getObsidianSteppeWasmKernel,
  getObsidianSteppeWasmModule,
  isObsidianSteppeWasmActive,
  isObsidianSteppeWasmEnabled,
  OBSIDIAN_STEPPE_WASM_MAX_BYTES,
  OBSIDIAN_STEPPE_WASM_MAX_PAGES,
  resetObsidianSteppeWasmForTests,
  setObsidianSteppeWasmEnabled,
} from './wasm/index.ts';

const obsidianSteppeDir = dirname(fileURLToPath(import.meta.url));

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

interface SequenceSpec {
  readonly sr: number;
  readonly blockSize: number;
  readonly blocks: number;
  readonly sample: Readonly<ObsidianSteppeSampleInput>;
  readonly triggers?: ReadonlyArray<{
    readonly block: number;
    readonly kind: 'shard' | 'column';
    readonly strength: number;
    readonly pan: number;
    readonly pitchScale: number;
  }>;
  readonly patches?: ReadonlyArray<{
    readonly block: number;
    readonly patch: Readonly<ObsidianSteppeSampleInput>;
  }>;
}

function runSequence(spec: SequenceSpec): {
  left: Float32Array;
  right: Float32Array;
  stats: ObsidianSteppeStats;
} {
  const engine = new ObsidianSteppeEngine(spec.sr, spec.sample);
  const left = new Float32Array(spec.blocks * spec.blockSize);
  const right = new Float32Array(spec.blocks * spec.blockSize);
  const bL = new Float32Array(spec.blockSize);
  const bR = new Float32Array(spec.blockSize);

  for (let b = 0; b < spec.blocks; b++) {
    if (spec.patches) {
      for (const p of spec.patches) {
        if (p.block === b) engine.setSample(p.patch);
      }
    }
    if (spec.triggers) {
      for (const tr of spec.triggers) {
        if (tr.block === b) {
          if (tr.kind === 'shard') {
            engine.triggerShardClink(tr.strength, tr.pan, tr.pitchScale);
          } else {
            engine.triggerColumnResonance(tr.strength, tr.pan, tr.pitchScale);
          }
        }
      }
    }
    engine.process(bL, bR);
    left.set(bL, b * spec.blockSize);
    right.set(bR, b * spec.blockSize);
  }
  return { left, right, stats: engine.stats() };
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('audio/obsidian-steppe WASM DSP kernel', () => {
  afterEach(() => {
    resetObsidianSteppeWasmForTests();
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, AudioWorklet-safe without atob/Buffer, and matches .wat/.wasm', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = decodeObsidianSteppeWasmBase64(AUDIO_OBSIDIAN_STEPPE_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(OBSIDIAN_STEPPE_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeObsidianSteppeWasmBase64('')).toHaveLength(0);
    expect(decodeObsidianSteppeWasmBase64('!!!')).toHaveLength(0);
    expect(decodeObsidianSteppeWasmBase64('éééé')).toHaveLength(0);
    expect(decodeObsidianSteppeWasmBase64('A')).toHaveLength(0);

    const helperBytes = getObsidianSteppeWasmBytes();
    const committed = new Uint8Array(
      readFileSync(join(obsidianSteppeDir, 'wasm', 'obsidian-steppe-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, helperBytes)).toBe(0);

    const mod = getObsidianSteppeWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);
    }

    const watSource = readFileSync(
      join(obsidianSteppeDir, 'wasm', 'obsidian-steppe-kernel.wat'),
      'utf8',
    );
    const watCodeOnly = watSource.replace(/;;.*$/gm, '');
    expect(watCodeOnly).toContain('(memory (export "mem") 1 1)');
    expect(watCodeOnly).not.toContain('memory.grow');

    const kernel = getObsidianSteppeWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isObsidianSteppeWasmActive()).toBe(true);
    expect(isObsidianSteppeWasmEnabled()).toBe(true);
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
    expect(kernel?.outL4096.buffer.byteLength).toBe(OBSIDIAN_STEPPE_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(obsidianSteppeDir, 'wasm', 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('clamps out-of-range frame counts cleanly without trapping or corrupting memory', () => {
    const kernel = getObsidianSteppeWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.stateF64.fill(0);
    kernel.stateI32.fill(0);
    kernel.vActive.fill(0);
    kernel.stateF64[0] = 48_000;
    kernel.stateF64[1] = 1 / 48_000;
    kernel.stateF64[2] = 0.001;
    kernel.stateF64[5] = 0.2;
    kernel.stateF64[6] = 0.2;
    kernel.stateF64[7] = 0.8;
    kernel.stateF64[15] = 0.2;
    kernel.stateF64[16] = 0.2;
    kernel.stateF64[17] = 0.8;
    kernel.stateI32[0] = 0x5c2e_91b3 | 0;
    kernel.stateI32[1] = 1;

    kernel.outL4096[0] = 0.25;
    kernel.outR4096[0] = -0.25;
    expect(() => kernel.renderBlock(0, 1)).not.toThrow();
    expect(() => kernel.renderBlock(-16, 1)).not.toThrow();
    expect(kernel.outL4096[0]).toBe(0.25);
    expect(kernel.outR4096[0]).toBe(-0.25);

    expect(() => kernel.renderBlock(20_000, 1)).not.toThrow();
    for (let i = 0; i < 64; i++) {
      expect(Number.isFinite(kernel.outL4096[i])).toBe(true);
      expect(Number.isFinite(kernel.outR4096[i])).toBe(true);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is missing, throws, or is disabled', () => {
    setObsidianSteppeWasmEnabled(false);
    expect(isObsidianSteppeWasmEnabled()).toBe(false);
    expect(isObsidianSteppeWasmActive()).toBe(false);
    {
      const engine = new ObsidianSteppeEngine(48_000, {
        steppePresence: 0.85,
        windSpeedMps: 14,
        mode: 'basalt-harp',
      });
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      engine.process(l, r);
      expect(Number.isFinite(l[64])).toBe(true);
      expect(engine.stats().peakAbs).toBeGreaterThan(0);
    }

    resetObsidianSteppeWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getObsidianSteppeWasmModule()).toBeNull();
      expect(isObsidianSteppeWasmActive()).toBe(false);
      const engine = new ObsidianSteppeEngine(48_000, {
        steppePresence: 0.9,
        windSpeedMps: 16,
      });
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      engine.process(l, r);
      expect(Number.isFinite(l[64])).toBe(true);
      expect(engine.stats().peakAbs).toBeGreaterThan(0);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
      resetObsidianSteppeWasmForTests();
    }

    const brokenWasm = {
      Module: () => {
        throw new Error('CSP disallow wasm');
      },
    };
    Object.defineProperty(globalThis, 'WebAssembly', { value: brokenWasm, configurable: true });
    try {
      expect(getObsidianSteppeWasmModule()).toBeNull();
      expect(isObsidianSteppeWasmActive()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
      resetObsidianSteppeWasmForTests();
    }
  });

  it('preserves exact 0.0000 silence in WASM for vacuum, wrecked, Option B, and idle regimes', () => {
    setObsidianSteppeWasmEnabled(true);
    expect(isObsidianSteppeWasmActive()).toBe(true);

    const silentCases: ReadonlyArray<{ name: string; sample: ObsidianSteppeSampleInput }> = [
      {
        name: 'vacuum',
        sample: { steppePresence: 1, windSpeedMps: 24, airDensity: 0.004, mode: 'basalt-harp' },
      },
      {
        name: 'wrecked',
        sample: {
          steppePresence: 1,
          windSpeedMps: 24,
          airDensity: 1,
          wrecked: true,
          mode: 'obsidian-plain',
        },
      },
      {
        name: 'option-b',
        sample: {
          steppePresence: 1,
          windSpeedMps: 24,
          airDensity: 1,
          inOptionBWindow: true,
          mode: 'mesa-rim',
        },
      },
      {
        name: 'idle',
        sample: { steppePresence: 0, windSpeedMps: 12, airDensity: 1, mode: 'sea-stack' },
      },
    ];

    for (const sc of silentCases) {
      const engine = new ObsidianSteppeEngine(48_000, sc.sample);
      const l = new Float32Array(256).fill(0.5);
      const r = new Float32Array(256).fill(-0.5);
      engine.process(l, r);
      for (let i = 0; i < l.length; i++) {
        expect(l[i], `${sc.name} L[${i}]`).toBe(0);
        expect(r[i], `${sc.name} R[${i}]`).toBe(0);
      }
      expect(engine.stats().peakAbs, sc.name).toBe(0);
    }
  });

  it('matches pure TS reference within < 1e-6 across all 4 modes, voice stealing, autonomous spawns (>72k frames), monoAudio, reducedMotion, and 5000-frame multi-chunking', () => {
    const scenarios: ReadonlyArray<{ name: string; spec: SequenceSpec }> = [
      ...OBSIDIAN_STEPPE_MODES.map((mode, idx) => ({
        name: `mode-${mode}`,
        spec: {
          sr: idx % 2 === 0 ? 48_000 : 44_100,
          blockSize: 128,
          blocks: 36,
          sample: {
            mode,
            steppePresence: 0.9,
            windSpeedMps: 12 + idx * 4,
            mineralDryness: 0.85,
            thermalShift: 0.75,
            gain: 1.0,
            seed: 1001 + idx * 97,
          },
          triggers: [
            { block: 2, kind: 'shard' as const, strength: 0.85, pan: -0.6, pitchScale: 1.15 },
            { block: 4, kind: 'column' as const, strength: 0.8, pan: 0.5, pitchScale: 0.92 },
            { block: 6, kind: 'shard' as const, strength: 0.95, pan: 0.8, pitchScale: 1.4 },
          ],
        },
      })),
      {
        name: 'voice-pool-saturation-and-stealing',
        spec: {
          sr: 48_000,
          blockSize: 128,
          blocks: 28,
          sample: {
            mode: 'obsidian-plain',
            steppePresence: 0.95,
            windSpeedMps: 20,
            mineralDryness: 1.0,
            thermalShift: 0.9,
            seed: 3333,
          },
          triggers: [
            { block: 1, kind: 'shard', strength: 0.9, pan: -0.9, pitchScale: 0.8 },
            { block: 1, kind: 'column', strength: 0.9, pan: -0.5, pitchScale: 0.9 },
            { block: 1, kind: 'shard', strength: 0.85, pan: -0.1, pitchScale: 1.0 },
            { block: 1, kind: 'column', strength: 0.85, pan: 0.2, pitchScale: 1.1 },
            { block: 1, kind: 'shard', strength: 0.8, pan: 0.5, pitchScale: 1.2 },
            { block: 1, kind: 'column', strength: 0.8, pan: 0.8, pitchScale: 1.3 },
            // 7th & 8th steal round-robin slots
            { block: 2, kind: 'shard', strength: 1.0, pan: -0.7, pitchScale: 1.5 },
            { block: 2, kind: 'column', strength: 1.0, pan: 0.7, pitchScale: 0.75 },
          ],
        },
      },
      {
        name: 'autonomous-spawns-76800-frames',
        spec: {
          sr: 48_000,
          blockSize: 128,
          blocks: 600,
          sample: {
            mode: 'basalt-harp',
            steppePresence: 1.0,
            windSpeedMps: 26,
            mineralDryness: 1.0,
            thermalShift: 1.0,
            gain: 1.1,
            seed: 4242,
          },
        },
      },
      {
        name: 'mono-audio-and-reduced-motion-with-patches',
        spec: {
          sr: 48_000,
          blockSize: 64,
          blocks: 48,
          sample: {
            mode: 'mesa-rim',
            steppePresence: 0.85,
            windSpeedMps: 18,
            mineralDryness: 0.9,
            thermalShift: 0.8,
            monoAudio: true,
            reducedMotion: true,
            seed: 5555,
          },
          triggers: [
            { block: 3, kind: 'shard', strength: 0.9, pan: -0.8, pitchScale: 1.1 },
            { block: 5, kind: 'column', strength: 0.85, pan: 0.8, pitchScale: 0.95 },
          ],
          patches: [
            { block: 16, patch: { airDensity: 0.002 } },
            { block: 24, patch: { airDensity: 1.0, mode: 'sea-stack', windSpeedMps: 22 } },
            { block: 36, patch: { inOptionBWindow: true } },
          ],
        },
      },
      {
        name: 'multi-chunk-5000-frames',
        spec: {
          sr: 48_000,
          blockSize: 5_000,
          blocks: 3,
          sample: {
            mode: 'basalt-harp',
            steppePresence: 0.95,
            windSpeedMps: 22,
            mineralDryness: 0.95,
            thermalShift: 0.85,
            seed: 6666,
          },
          triggers: [
            { block: 0, kind: 'shard', strength: 0.9, pan: -0.45, pitchScale: 1.1 },
            { block: 1, kind: 'column', strength: 0.85, pan: 0.65, pitchScale: 0.85 },
          ],
        },
      },
    ];

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      setObsidianSteppeWasmEnabled(true);
      expect(isObsidianSteppeWasmActive()).toBe(true);
      const wasmRes = runSequence(sc.spec);

      setObsidianSteppeWasmEnabled(false);
      const tsRes = runSequence(sc.spec);

      const diffL = maxAbsDiff(wasmRes.left, tsRes.left);
      const diffR = maxAbsDiff(wasmRes.right, tsRes.right);
      const worst = Math.max(diffL, diffR);
      if (worst > globalMaxDiff) globalMaxDiff = worst;

      expect(worst, `scenario ${sc.name}`).toBeLessThan(1e-6);
      expect(wasmRes.stats.shardCount, `${sc.name} shardCount`).toBe(tsRes.stats.shardCount);
      expect(wasmRes.stats.columnCount, `${sc.name} columnCount`).toBe(tsRes.stats.columnCount);
      expect(wasmRes.stats.activeVoices, `${sc.name} activeVoices`).toBe(tsRes.stats.activeVoices);
      expect(Math.abs(wasmRes.stats.harpEnv - tsRes.stats.harpEnv), sc.name).toBeLessThan(1e-6);
      expect(Math.abs(wasmRes.stats.humEnv - tsRes.stats.humEnv), sc.name).toBeLessThan(1e-6);
      expect(Math.abs(wasmRes.stats.peakAbs - tsRes.stats.peakAbs), sc.name).toBeLessThan(1e-6);

      if (sc.name === 'autonomous-spawns-76800-frames') {
        expect(wasmRes.stats.shardCount).toBeGreaterThan(0);
        expect(wasmRes.stats.columnCount).toBeGreaterThan(0);
      }

      if (sc.spec.sample.monoAudio) {
        for (let i = 0; i < wasmRes.left.length; i++) {
          expect(wasmRes.left[i], `monoAudio bit-identity [${i}]`).toBe(wasmRes.right[i]);
        }
      }
    }

    console.log(
      `[audio obsidian-steppe wasm] differential parity maxAbsDiff=${globalMaxDiff.toExponential(3)} (limit=1.000e-6)`,
    );
  });

  it('keeps sampleMonoAudio decoupled from aliased outR === outL fold-down across autonomous spawns (>72k frames)', () => {
    const sample: ObsidianSteppeSampleInput = {
      mode: 'obsidian-plain',
      steppePresence: 1.0,
      windSpeedMps: 26,
      mineralDryness: 1.0,
      thermalShift: 1.0,
      monoAudio: false,
      seed: 9091,
    };

    const runAliasedThenStereo = (): {
      aliased: Float32Array;
      stereoL: Float32Array;
      stereoR: Float32Array;
      stats: ObsidianSteppeStats;
    } => {
      const eng = new ObsidianSteppeEngine(48_000, sample);
      const aliasedBlocks = 600; // 76,800 frames (guarantees autonomous shard & column spawns)
      const stereoBlocks = 24;
      const aliased = new Float32Array(aliasedBlocks * 128);
      const stereoL = new Float32Array(stereoBlocks * 128);
      const stereoR = new Float32Array(stereoBlocks * 128);
      const monoBuf = new Float32Array(128);
      const bL = new Float32Array(128);
      const bR = new Float32Array(128);

      for (let b = 0; b < aliasedBlocks; b++) {
        eng.process(monoBuf, monoBuf);
        aliased.set(monoBuf, b * 128);
      }
      for (let b = 0; b < stereoBlocks; b++) {
        eng.process(bL, bR);
        stereoL.set(bL, b * 128);
        stereoR.set(bR, b * 128);
      }
      return { aliased, stereoL, stereoR, stats: eng.stats() };
    };

    setObsidianSteppeWasmEnabled(true);
    const wasmRes = runAliasedThenStereo();

    setObsidianSteppeWasmEnabled(false);
    const tsRes = runAliasedThenStereo();

    expect(wasmRes.stats.shardCount).toBeGreaterThan(0);
    expect(wasmRes.stats.columnCount).toBeGreaterThan(0);
    expect(wasmRes.stats.shardCount).toBe(tsRes.stats.shardCount);
    expect(wasmRes.stats.columnCount).toBe(tsRes.stats.columnCount);
    expect(maxAbsDiff(wasmRes.aliased, tsRes.aliased)).toBeLessThan(1e-6);
    expect(maxAbsDiff(wasmRes.stereoL, tsRes.stereoL)).toBeLessThan(1e-6);
    expect(maxAbsDiff(wasmRes.stereoR, tsRes.stereoR)).toBeLessThan(1e-6);
  });

  it('isolates interleaved engines and handles mid-stream TS <-> WASM toggle without drift', () => {
    const sampleA: ObsidianSteppeSampleInput = {
      mode: 'basalt-harp',
      steppePresence: 0.9,
      windSpeedMps: 14,
      mineralDryness: 0.7,
      thermalShift: 0.6,
      seed: 101,
    };
    const sampleB: ObsidianSteppeSampleInput = {
      mode: 'sea-stack',
      steppePresence: 1.0,
      windSpeedMps: 24,
      mineralDryness: 1.0,
      thermalShift: 0.95,
      seed: 202,
    };

    const blocks = 32;
    setObsidianSteppeWasmEnabled(true);
    const soloA = runSequence({ sr: 48_000, blockSize: 128, blocks, sample: sampleA });
    const soloB = runSequence({ sr: 48_000, blockSize: 128, blocks, sample: sampleB });

    const engA = new ObsidianSteppeEngine(48_000, sampleA);
    const engB = new ObsidianSteppeEngine(48_000, sampleB);
    const interAL = new Float32Array(blocks * 128);
    const interAR = new Float32Array(blocks * 128);
    const interBL = new Float32Array(blocks * 128);
    const interBR = new Float32Array(blocks * 128);
    const tmpL = new Float32Array(128);
    const tmpR = new Float32Array(128);

    for (let b = 0; b < blocks; b++) {
      engA.process(tmpL, tmpR);
      interAL.set(tmpL, b * 128);
      interAR.set(tmpR, b * 128);
      engB.process(tmpL, tmpR);
      interBL.set(tmpL, b * 128);
      interBR.set(tmpR, b * 128);
    }

    expect(maxAbsDiff(interAL, soloA.left)).toBe(0);
    expect(maxAbsDiff(interAR, soloA.right)).toBe(0);
    expect(maxAbsDiff(interBL, soloB.left)).toBe(0);
    expect(maxAbsDiff(interBR, soloB.right)).toBe(0);

    setObsidianSteppeWasmEnabled(false);
    const refTs = runSequence({ sr: 48_000, blockSize: 128, blocks, sample: sampleB });

    const toggled = new ObsidianSteppeEngine(48_000, sampleB);
    const togL = new Float32Array(blocks * 128);
    const togR = new Float32Array(blocks * 128);
    for (let b = 0; b < blocks; b++) {
      setObsidianSteppeWasmEnabled(b % 2 === 0);
      toggled.process(tmpL, tmpR);
      togL.set(tmpL, b * 128);
      togR.set(tmpR, b * 128);
    }
    expect(maxAbsDiff(togL, refTs.left)).toBeLessThan(1e-6);
    expect(maxAbsDiff(togR, refTs.right)).toBeLessThan(1e-6);
  });

  it('allocates zero Float32Arrays in the hot process() path after pre-warmed construction', () => {
    setObsidianSteppeWasmEnabled(true);
    const engine = new ObsidianSteppeEngine(48_000, {
      mode: 'basalt-harp',
      steppePresence: 0.95,
      windSpeedMps: 22,
      mineralDryness: 0.95,
      thermalShift: 0.9,
      seed: 7070,
    });
    engine.triggerShardClink(0.85, -0.4, 1.1);
    engine.triggerColumnResonance(0.8, 0.4, 0.95);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    const origFloat32Array = globalThis.Float32Array;
    let allocCount = 0;
    const TrackedFloat32Array = new Proxy(origFloat32Array, {
      construct(target, args, newTarget) {
        allocCount += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(globalThis, 'Float32Array', {
      value: TrackedFloat32Array,
      configurable: true,
    });
    try {
      for (let b = 0; b < 64; b++) {
        engine.process(outL, outR);
      }
    } finally {
      Object.defineProperty(globalThis, 'Float32Array', {
        value: origFloat32Array,
        configurable: true,
      });
    }

    expect(allocCount).toBe(0);
  });

  it('meets Rule-9 AudioWorklet CPU budget (<= 0.05 ms real / 0.50 ms 10x CI cap) in WASM and measures TS baseline', async () => {
    const stressSample: ObsidianSteppeSampleInput = {
      mode: 'basalt-harp',
      steppePresence: 1.0,
      windSpeedMps: 26,
      mineralDryness: 1.0,
      thermalShift: 0.95,
      gain: 1.0,
      seed: 7_777,
    };

    const seedVoices = (eng: ObsidianSteppeEngine) => {
      eng.triggerShardClink(0.9, -0.7, 1.1);
      eng.triggerColumnResonance(0.9, 0.6, 0.9);
      eng.triggerShardClink(0.85, 0.2, 1.3);
      eng.triggerColumnResonance(0.85, -0.3, 1.05);
      eng.triggerShardClink(0.8, -0.5, 0.85);
      eng.triggerColumnResonance(0.8, 0.4, 1.2);
    };

    const wasmEngine = new ObsidianSteppeEngine(48_000, stressSample);
    const tsEngine = new ObsidianSteppeEngine(48_000, stressSample);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 40;

    setObsidianSteppeWasmEnabled(true);
    expect(isObsidianSteppeWasmActive()).toBe(true);
    seedVoices(wasmEngine);
    for (let i = 0; i < 64; i++) wasmEngine.process(outL, outR);
    const wasmBudget = await measureBudget(
      () => {
        seedVoices(wasmEngine);
        for (let b = 0; b < BLOCKS; b++) wasmEngine.process(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setObsidianSteppeWasmEnabled(false);
    seedVoices(tsEngine);
    for (let i = 0; i < 64; i++) tsEngine.process(outL, outR);
    const tsBudget = await measureBudget(
      () => {
        seedVoices(tsEngine);
        for (let b = 0; b < BLOCKS; b++) tsEngine.process(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmBlockRaw = wasmBudget.ms / BLOCKS;
    const wasmBlockNorm = wasmBudget.normalisedMs / BLOCKS;
    const tsBlockRaw = tsBudget.ms / BLOCKS;
    const tsBlockNorm = tsBudget.normalisedMs / BLOCKS;
    const ratio = wasmBlockNorm > 0 ? tsBlockNorm / wasmBlockNorm : 1;

    // Real budget: <= 0.05 ms per 128-frame block; 10x CI guard: 0.50 ms (AGENTS.md Rule 9).
    console.log(
      `[audio obsidian-steppe wasm] wasm=${wasmBlockRaw.toFixed(4)} ms (norm=${wasmBlockNorm.toFixed(4)} ms) vs ts=${tsBlockRaw.toFixed(4)} ms (norm=${tsBlockNorm.toFixed(4)} ms) speedup=${ratio.toFixed(2)}x factor=${wasmBudget.runnerFactor.toFixed(2)}`,
    );
    expect(wasmBlockNorm).toBeLessThan(0.5);
  });
});

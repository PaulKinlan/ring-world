import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { CoralLagoonEngine } from './engine.ts';
import {
  CORAL_LAGOON_MODES,
  type CoralLagoonSampleInput,
  isCoralLagoonWasmAvailable,
  isCoralLagoonWasmEnabled,
  setCoralLagoonWasmEnabled,
} from './public.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import { AUDIO_CORAL_LAGOON_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CORAL_LAGOON_WASM_MAX_BYTES,
  decodeCoralLagoonWasmBase64,
  getCoralLagoonWasmKernel,
  resetCoralLagoonWasmForTests,
} from './wasm/index.ts';

const wasmDir = join(dirname(fileURLToPath(import.meta.url)), 'wasm');

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > max) max = d;
  }
  return max;
}

function maxAbs(buf: Float32Array): number {
  let max = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = Math.abs(buf[i] ?? 0);
    if (v > max) max = v;
  }
  return max;
}

describe('coral-lagoon WAT/WASM AudioWorklet DSP kernel', () => {
  it('enforces <= 4,096 B cap, zero imports, static 1-page memory, AudioWorklet-safe base64, and wat2wasm parity', () => {
    const committedWasm = new Uint8Array(readFileSync(join(wasmDir, 'coral-lagoon-kernel.wasm')));
    const watSource = readFileSync(join(wasmDir, 'coral-lagoon-kernel.wat'), 'utf8');
    const indexSource = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    const bytesSource = readFileSync(join(wasmDir, 'bytes.ts'), 'utf8');

    expect(committedWasm.byteLength).toBeGreaterThan(100);
    expect(committedWasm.byteLength).toBeLessThanOrEqual(CORAL_LAGOON_WASM_MAX_BYTES);
    expect(WebAssembly.validate(committedWasm)).toBe(true);

    const decoded = decodeCoralLagoonWasmBase64(AUDIO_CORAL_LAGOON_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(committedWasm.byteLength);
    for (let i = 0; i < committedWasm.byteLength; i++) {
      expect(decoded[i]).toBe(committedWasm[i]);
    }
    expect(indexSource).not.toMatch(/\batob\s*\(/);
    expect(indexSource).not.toMatch(/\bBuffer\s*\./);
    expect(bytesSource).not.toMatch(/\batob\s*\(/);
    expect(bytesSource).not.toMatch(/\bBuffer\s*\./);

    const watCode = watSource.replace(/;;[^\n]*/g, '');
    expect(watCode).toContain('(memory (export "mem") 1 1)');
    expect(watCode).not.toContain('memory.grow');
    expect(watCode).not.toContain('(import ');

    const mod = new WebAssembly.Module(committedWasm);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['mem', 'renderBlock']);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const kernel = getCoralLagoonWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(committedWasm.byteLength);

    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm) {
      const tmp = mkdtempSync(join(tmpdir(), 'coral-lagoon-wat-test-'));
      try {
        const outPath = join(tmp, 'rebuilt.wasm');
        execFileSync(wat2wasm, [join(wasmDir, 'coral-lagoon-kernel.wat'), '-o', outPath]);
        const rebuilt = new Uint8Array(readFileSync(outPath));
        expect(rebuilt.byteLength).toBe(committedWasm.byteLength);
        for (let i = 0; i < committedWasm.byteLength; i++) {
          expect(rebuilt[i]).toBe(committedWasm[i]);
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it('matches pure-TS within < 1e-6 across all 4 reef modes, transients, 5000-frame chunks, monoAudio, silence, and interleaved toggling', () => {
    expect(isCoralLagoonWasmAvailable()).toBe(true);
    expect(isCoralLagoonWasmEnabled()).toBe(true);

    let worstDiff = 0;
    try {
      // 1. All 4 reef modes + reducedMotion + manual & stochastic shrimp/bubble transients.
      for (const mode of CORAL_LAGOON_MODES) {
        const sample: CoralLagoonSampleInput = {
          mode,
          lagoonPresence: 0.94,
          reefVitality: 0.92,
          windSpeedMps: 14,
          duskFactor: 0.78,
          airDensity: 1,
          gain: 0.75,
          seed: 0x33c0_a701,
        };
        const wasmEng = new CoralLagoonEngine(48_000, sample);
        const tsEng = new CoralLagoonEngine(48_000, sample);
        wasmEng.triggerShrimpSnap(0.85, -0.6, 1.15);
        tsEng.triggerShrimpSnap(0.85, -0.6, 1.15);
        wasmEng.triggerReefBubble(0.8, 0.55, 0.92);
        tsEng.triggerReefBubble(0.8, 0.55, 0.92);

        const wL = new Float32Array(128);
        const wR = new Float32Array(128);
        const tL = new Float32Array(128);
        const tR = new Float32Array(128);

        for (let b = 0; b < 64; b++) {
          if (b === 32) {
            wasmEng.setSample({ reducedMotion: true });
            tsEng.setSample({ reducedMotion: true });
          }
          setCoralLagoonWasmEnabled(true);
          wasmEng.process(wL, wR);
          setCoralLagoonWasmEnabled(false);
          tsEng.process(tL, tR);

          const dL = maxAbsDiff(wL, tL);
          const dR = maxAbsDiff(wR, tR);
          if (dL > worstDiff) worstDiff = dL;
          if (dR > worstDiff) worstDiff = dR;
          expect(dL, `${mode} L block ${b}`).toBeLessThan(1e-6);
          expect(dR, `${mode} R block ${b}`).toBeLessThan(1e-6);
        }

        const ws = wasmEng.stats();
        const ts = tsEng.stats();
        expect(ws.blocks).toBe(ts.blocks);
        expect(ws.shrimpCount).toBe(ts.shrimpCount);
        expect(ws.bubbleCount).toBe(ts.bubbleCount);
        expect(ws.activeVoices).toBe(ts.activeVoices);
        expect(Math.abs(ws.peakAbs - ts.peakAbs)).toBeLessThan(1e-6);
      }

      // 2. Large > 4096-frame chunking (5,000 frames) + stochastic triggers.
      const bigSample: CoralLagoonSampleInput = {
        mode: 'atoll-reef',
        lagoonPresence: 0.95,
        reefVitality: 1.0,
        windSpeedMps: 16,
        duskFactor: 0.9,
        airDensity: 1,
        gain: 0.8,
        seed: 0x51a7_9903,
      };
      const bigWasm = new CoralLagoonEngine(48_000, bigSample);
      const bigTs = new CoralLagoonEngine(48_000, bigSample);
      const bigWL = new Float32Array(5_000);
      const bigWR = new Float32Array(5_000);
      const bigTL = new Float32Array(5_000);
      const bigTR = new Float32Array(5_000);
      setCoralLagoonWasmEnabled(true);
      bigWasm.process(bigWL, bigWR);
      setCoralLagoonWasmEnabled(false);
      bigTs.process(bigTL, bigTR);
      const bigDL = maxAbsDiff(bigWL, bigTL);
      const bigDR = maxAbsDiff(bigWR, bigTR);
      if (bigDL > worstDiff) worstDiff = bigDL;
      if (bigDR > worstDiff) worstDiff = bigDR;
      expect(bigDL).toBeLessThan(1e-6);
      expect(bigDR).toBeLessThan(1e-6);

      // 3. monoAudio bit-identity (outL[i] === outR[i]) + aliased (outL === outR) safety.
      const monoSample: CoralLagoonSampleInput = {
        ...bigSample,
        monoAudio: true,
      };
      const monoWasm = new CoralLagoonEngine(48_000, monoSample);
      const monoTs = new CoralLagoonEngine(48_000, monoSample);
      monoWasm.triggerShrimpSnap(0.9, 0.9, 1.0);
      monoTs.triggerShrimpSnap(0.9, 0.9, 1.0);
      const mWL = new Float32Array(256);
      const mWR = new Float32Array(256);
      const mTL = new Float32Array(256);
      const mTR = new Float32Array(256);
      setCoralLagoonWasmEnabled(true);
      monoWasm.process(mWL, mWR);
      setCoralLagoonWasmEnabled(false);
      monoTs.process(mTL, mTR);
      for (let i = 0; i < mWL.length; i++) {
        expect(mWL[i]).toBe(mWR[i]);
      }
      expect(maxAbsDiff(mWL, mTL)).toBeLessThan(1e-6);

      const aliasWasm = new CoralLagoonEngine(48_000, bigSample);
      const aliasTs = new CoralLagoonEngine(48_000, bigSample);
      const aliasW = new Float32Array(128);
      const aliasT = new Float32Array(128);
      setCoralLagoonWasmEnabled(true);
      aliasWasm.process(aliasW, aliasW);
      setCoralLagoonWasmEnabled(false);
      aliasTs.process(aliasT, aliasT);
      expect(maxAbsDiff(aliasW, aliasT)).toBeLessThan(1e-6);

      // 4. Exact 0.0000 silence fast-path on vacuum / wrecked / Option B / absent.
      setCoralLagoonWasmEnabled(true);
      const silL = new Float32Array(128);
      const silR = new Float32Array(128);
      for (const patch of [
        { lagoonPresence: 0.95, airDensity: 0, gain: 0.8 },
        { lagoonPresence: 0.95, airDensity: 1, wrecked: true, gain: 0.8 },
        { lagoonPresence: 0.95, airDensity: 1, inOptionBWindow: true, gain: 0.8 },
        { lagoonPresence: 0, airDensity: 1, gain: 0.8 },
      ] as const) {
        const silEng = new CoralLagoonEngine(48_000, patch);
        silL.fill(1);
        silR.fill(1);
        silEng.process(silL, silR);
        expect(maxAbs(silL)).toBe(0);
        expect(maxAbs(silR)).toBe(0);
      }

      // 5. Dual-engine isolation & mid-stream WASM <-> TS toggling.
      const isoA = new CoralLagoonEngine(48_000, { ...bigSample, mode: 'kelp-cove', seed: 111 });
      const isoB = new CoralLagoonEngine(48_000, { ...bigSample, mode: 'tide-pool', seed: 222 });
      const refA = new CoralLagoonEngine(48_000, { ...bigSample, mode: 'kelp-cove', seed: 111 });
      const refB = new CoralLagoonEngine(48_000, { ...bigSample, mode: 'tide-pool', seed: 222 });
      const aL = new Float32Array(128);
      const aR = new Float32Array(128);
      const bL = new Float32Array(128);
      const bR = new Float32Array(128);
      const raL = new Float32Array(128);
      const raR = new Float32Array(128);
      const rbL = new Float32Array(128);
      const rbR = new Float32Array(128);

      for (let i = 0; i < 12; i++) {
        setCoralLagoonWasmEnabled(i % 2 === 0);
        isoA.process(aL, aR);
        isoB.process(bL, bR);
        setCoralLagoonWasmEnabled(false);
        refA.process(raL, raR);
        refB.process(rbL, rbR);
        expect(maxAbsDiff(aL, raL)).toBeLessThan(1e-6);
        expect(maxAbsDiff(aR, raR)).toBeLessThan(1e-6);
        expect(maxAbsDiff(bL, rbL)).toBeLessThan(1e-6);
        expect(maxAbsDiff(bR, rbR)).toBeLessThan(1e-6);
      }

      console.info(
        `[coral-lagoon/wasm] Float32 parity verified across 4 modes + 5000f + mono + interleaved toggle: maxAbsDiff=${worstDiff.toExponential(3)} (< 1e-6)`,
      );
    } finally {
      setCoralLagoonWasmEnabled(true);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is missing or throws during instantiation', () => {
    const sample: CoralLagoonSampleInput = {
      mode: 'biolum-shoal',
      lagoonPresence: 0.9,
      reefVitality: 0.85,
      windSpeedMps: 10,
      duskFactor: 0.85,
      airDensity: 1,
      gain: 0.7,
      seed: 0x9988_7766,
    };
    const savedWebAssembly = globalThis.WebAssembly;
    setCoralLagoonWasmEnabled(false);
    const refEng = new CoralLagoonEngine(48_000, sample);
    refEng.triggerReefBubble(0.8, 0.2, 1.1);
    const refL = new Float32Array(128);
    const refR = new Float32Array(128);
    refEng.process(refL, refR);

    try {
      // Case 1: WebAssembly missing
      resetCoralLagoonWasmForTests();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(isCoralLagoonWasmAvailable()).toBe(false);
      const eng1 = new CoralLagoonEngine(48_000, sample);
      eng1.triggerReefBubble(0.8, 0.2, 1.1);
      const l1 = new Float32Array(128);
      const r1 = new Float32Array(128);
      eng1.process(l1, r1);
      expect(maxAbsDiff(l1, refL)).toBe(0);
      expect(maxAbsDiff(r1, refR)).toBe(0);

      // Case 2: WebAssembly.Module throws (CSP disallowing wasm-eval)
      resetCoralLagoonWasmForTests();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: function throwingModule() {
            throw new Error('CSP blocked WebAssembly.Module');
          },
          Instance: savedWebAssembly.Instance,
          Memory: savedWebAssembly.Memory,
        },
        configurable: true,
        writable: true,
      });
      expect(isCoralLagoonWasmAvailable()).toBe(false);
      const eng2 = new CoralLagoonEngine(48_000, sample);
      eng2.triggerReefBubble(0.8, 0.2, 1.1);
      const l2 = new Float32Array(128);
      const r2 = new Float32Array(128);
      eng2.process(l2, r2);
      expect(maxAbsDiff(l2, refL)).toBe(0);
      expect(maxAbsDiff(r2, refR)).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: savedWebAssembly,
        configurable: true,
        writable: true,
      });
      resetCoralLagoonWasmForTests();
    }
    expect(isCoralLagoonWasmAvailable()).toBe(true);
  });

  it('measures 128-frame AudioWorklet WASM vs pure-TS speedup under Rule-9 10x budget cap', async () => {
    const sample: CoralLagoonSampleInput = {
      mode: 'atoll-reef',
      lagoonPresence: 0.95,
      reefVitality: 0.95,
      windSpeedMps: 14,
      duskFactor: 0.85,
      airDensity: 1,
      gain: 0.75,
      seed: 0x33c0_a701,
    };
    const BLOCKS = 200;
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    const wasmEng = new CoralLagoonEngine(48_000, sample);
    wasmEng.triggerShrimpSnap(0.8, -0.4, 1.0);
    wasmEng.triggerReefBubble(0.8, 0.4, 1.0);
    const tsEng = new CoralLagoonEngine(48_000, sample);
    tsEng.triggerShrimpSnap(0.8, -0.4, 1.0);
    tsEng.triggerReefBubble(0.8, 0.4, 1.0);

    try {
      setCoralLagoonWasmEnabled(true);
      const wasmRes = await measureBudget(
        () => {
          for (let i = 0; i < BLOCKS; i++) {
            if ((i & 31) === 0) {
              wasmEng.triggerShrimpSnap(0.7, -0.3, 1.05);
              wasmEng.triggerReefBubble(0.7, 0.3, 0.95);
            }
            wasmEng.process(outL, outR);
          }
        },
        { rounds: 5, warmups: 2 },
      );

      setCoralLagoonWasmEnabled(false);
      const tsRes = await measureBudget(
        () => {
          for (let i = 0; i < BLOCKS; i++) {
            if ((i & 31) === 0) {
              tsEng.triggerShrimpSnap(0.7, -0.3, 1.05);
              tsEng.triggerReefBubble(0.7, 0.3, 0.95);
            }
            tsEng.process(outL, outR);
          }
        },
        { rounds: 5, warmups: 2 },
      );

      const wasmPerBlockMs = wasmRes.ms / BLOCKS;
      const wasmNormMs = wasmRes.normalisedMs / BLOCKS;
      const tsPerBlockMs = tsRes.ms / BLOCKS;
      const speedup = tsPerBlockMs / Math.max(wasmPerBlockMs, 1e-6);

      console.info(
        `[coral-lagoon/wasm] 128-frame AudioWorklet @ 48 kHz: wasm=${wasmPerBlockMs.toFixed(4)}ms/block (norm=${wasmNormMs.toFixed(4)}ms) vs ts=${tsPerBlockMs.toFixed(4)}ms/block (${speedup.toFixed(2)}x speedup, factor=${wasmRes.runnerFactor.toFixed(2)})`,
      );
      // Rule-9 10x CI cap (real budget <= 0.05 ms/block -> 10x cap 0.5 ms/block).
      expect(wasmNormMs).toBeLessThan(0.5);
    } finally {
      setCoralLagoonWasmEnabled(true);
    }
  });
});

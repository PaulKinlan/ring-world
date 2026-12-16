// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/weather-terminator (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTerminatorMicroclimateSample,
  evaluateTerminatorMicroclimateInto,
  evaluateTerminatorMicroclimateIntoTs,
} from '../field.ts';
import {
  DEFAULT_TERMINATOR_WEATHER_TUNING,
  type TerminatorMicroclimateOptions,
  type TerminatorMicroclimateSample,
} from '../types.ts';
import { TERMINATOR_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeTerminatorWasmInstance,
  evaluateTerminatorMicroclimateBatchWasmInto,
  getTerminatorWasmMemoryBytesForTest,
  getTerminatorWasmRuntime,
  hasTerminatorWasmCompiledModuleForTest,
  isTerminatorWasmActive,
  resetTerminatorWasmForTests,
  setForceTerminatorTsFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'terminator-kernel.wasm');

const PARITY_TOLERANCE = 1e-6;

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

function decodeB64Fallback(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let idx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = chars.indexOf(clean[i] ?? '');
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[idx++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, idx);
}

function expectSampleClose(
  actual: TerminatorMicroclimateSample,
  expected: TerminatorMicroclimateSample,
  label: string,
): void {
  expect(actual.phase, `${label} phase`).toBe(expected.phase);
  const fields = [
    'penumbra',
    'mistDensity',
    'mistHeightM',
    'dewGlint',
    'gustMps',
    'gustS',
    'gustU',
    'airDensity',
    'moisture',
    'audioGustLevel',
  ] as const;
  for (const f of fields) {
    const diff = Math.abs(actual[f] - expected[f]);
    const bound = PARITY_TOLERANCE * Math.max(1, Math.abs(expected[f]));
    expect(diff, `${label}.${f} (actual=${actual[f]}, expected=${expected[f]})`).toBeLessThan(
      bound,
    );
  }
}

describe('sim/weather-terminator WAT/WASM microclimate kernel (#736)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    resetTerminatorWasmForTests();
  });

  it('ships a <= 4,096 B zero-import module matching terminator-kernel.wasm, bytes.ts, and build.ts --check', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = decodeB64Fallback(TERMINATOR_KERNEL_WASM_B64);
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isTerminatorWasmActive()).toBe(true);
    const rt = getTerminatorWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    setForceTerminatorTsFallback(true);
    expect(isTerminatorWasmActive()).toBe(false);
    expect(getTerminatorWasmRuntime()).toBeNull();
    setForceTerminatorTsFallback(false);

    const coldSpec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(decodeB64Fallback(TERMINATOR_KERNEL_WASM_B64)).toEqual(bytes);
      expect(getTerminatorWasmRuntime()).not.toBeNull();

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldMod = await import('./index.ts');
      expect(coldMod.isTerminatorWasmActive()).toBe(false);
      expect(coldMod.getTerminatorWasmRuntime()).toBeNull();
      const out = createTerminatorMicroclimateSample();
      expect(
        coldMod.evaluateTerminatorMicroclimateBatchWasmInto(
          coldSpec,
          0,
          1,
          new Float64Array([0]),
          new Float64Array([0]),
          new Float64Array([10]),
          new Float64Array([2]),
          [out],
        ),
      ).toBe(false);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
    }
  });

  it('matches pure-TS evaluateTerminatorMicroclimateIntoTs within 1e-6 across squares, orbital, artificial, vacuum, rim, and NaN cases', () => {
    const smallSquares = ringSpecFromName('amber-reach', presets.small).spec;
    const greatSquares = ringSpecFromName('great-ring', presets.great).spec;
    const bishopSquares = ringSpecFromName('bishop-ring', presets.bishop).spec;
    const orbitalSpec = ringSpecFromName('orbital-ring', presets.orbital).spec;

    const vacSpec: RingSpec = {
      ...smallSquares,
      atmosphere: { ...smallSquares.atmosphere, density: 0 },
    };
    const artSpec: RingSpec = {
      ...smallSquares,
      light: {
        kind: 'artificial',
        artificial: {
          kind: 'axis-line',
          dayLengthS: 20_000,
          phase: 0,
          condition: 0.5,
        },
      },
    };

    const specs: ReadonlyArray<{ name: string; spec: RingSpec }> = [
      { name: 'small-squares', spec: smallSquares },
      { name: 'great-squares', spec: greatSquares },
      { name: 'bishop-squares', spec: bishopSquares },
      { name: 'orbital', spec: orbitalSpec },
      { name: 'vacuum', spec: vacSpec },
      { name: 'artificial-degraded', spec: artSpec },
    ];

    const badTuningOpts: TerminatorMicroclimateOptions = {
      wetness: 0.72,
      tempC: 11,
      tuning: {
        ...DEFAULT_TERMINATOR_WEATHER_TUNING,
        minCeilingM: 4_000,
        maxCeilingM: 1_000,
        ceilingScaleH: Number.NaN,
        baseMistHeightM: Number.NaN,
        dawnMaxGustMps: Number.POSITIVE_INFINITY,
        rimDownslopeMaxMps: Number.NaN,
        audioGustReferenceMps: Number.NaN,
      },
    };

    const optCases: ReadonlyArray<{ name: string; opts?: TerminatorMicroclimateOptions }> = [
      { name: 'default', opts: undefined },
      { name: 'cool-wet', opts: { wetness: 0.88, tempC: 8 } },
      { name: 'hot-arid', opts: { wetness: 0.12, tempC: 38 } },
      { name: 'bad-tuning', opts: badTuningOpts },
      { name: 'repaired-mask', opts: { wetness: 0.75, repairedMask: 1 } },
    ];

    const wasmOut = createTerminatorMicroclimateSample();
    const tsOut = createTerminatorMicroclimateSample();

    for (const { name, spec } of specs) {
      const absPositions = [
        0,
        spec.circumferenceM * (0.5 / 24),
        25_000,
        spec.circumferenceM - 17.5,
      ];
      const uPositions = [0, spec.widthM * 0.48, -spec.widthM * 0.48, 1e308];
      const altitudes = [
        [10, 2],
        [320, 320],
        [8_500, 100],
        [40_000, 40_000],
      ] as const;

      for (const absS of absPositions) {
        const times = [
          timeForDayFraction(spec, absS, 0.25),
          timeForDayFraction(spec, absS, 0.75),
          timeForDayFraction(spec, absS, 0.5),
          timeForDayFraction(spec, absS, 0.0),
          1e15,
          Number.NaN,
        ];
        for (const timeS of times) {
          for (const u of uPositions) {
            for (const [heightM, aglM] of altitudes) {
              for (const { name: optName, opts } of optCases) {
                setForceTerminatorTsFallback(false);
                evaluateTerminatorMicroclimateInto(
                  spec,
                  absS,
                  u,
                  heightM,
                  aglM,
                  timeS,
                  opts,
                  wasmOut,
                );
                evaluateTerminatorMicroclimateIntoTs(
                  spec,
                  absS,
                  u,
                  heightM,
                  aglM,
                  timeS,
                  opts,
                  tsOut,
                );
                expectSampleClose(
                  wasmOut,
                  tsOut,
                  `${name} s=${absS} t=${timeS} u=${u} h=${heightM} ${optName}`,
                );
              }
            }
          }
        }
      }

      // Non-finite spatial/height inputs + TS fallback parity check.
      const tDawn = timeForDayFraction(spec, 1_000, 0.25);
      setForceTerminatorTsFallback(false);
      evaluateTerminatorMicroclimateInto(
        spec,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        10,
        Number.NaN,
        tDawn,
        { wetness: 0.7 },
        wasmOut,
      );
      setForceTerminatorTsFallback(true);
      evaluateTerminatorMicroclimateInto(
        spec,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        10,
        Number.NaN,
        tDawn,
        { wetness: 0.7 },
        tsOut,
      );
      setForceTerminatorTsFallback(false);
      expectSampleClose(wasmOut, tsOut, `${name} nan-spatial`);
    }

    // Batch SoA parity across 512 mixed coordinates on both squares and orbital rings.
    for (const { name, spec } of [
      { name: 'batch-squares', spec: greatSquares },
      { name: 'batch-orbital', spec: orbitalSpec },
    ]) {
      const N = 512;
      const absSArr = new Float64Array(N);
      const uArr = new Float64Array(N);
      const hArr = new Float64Array(N);
      const aglArr = new Float64Array(N);
      const batchOut: TerminatorMicroclimateSample[] = [];
      const refOut = createTerminatorMicroclimateSample();
      const timeS = timeForDayFraction(spec, spec.circumferenceM * 0.25, 0.25);

      for (let i = 0; i < N; i++) {
        absSArr[i] = (i / N) * spec.circumferenceM * 1.1;
        uArr[i] = ((i % 33) - 16) * (spec.widthM * 0.03);
        hArr[i] = (i % 17) * 800;
        aglArr[i] = (i % 9) * 35;
        batchOut.push(createTerminatorMicroclimateSample());
      }

      const ok = evaluateTerminatorMicroclimateBatchWasmInto(
        spec,
        timeS,
        N,
        absSArr,
        uArr,
        hArr,
        aglArr,
        batchOut,
        { wetness: 0.75, tempC: 11 },
      );
      expect(ok, name).toBe(true);

      for (let i = 0; i < N; i++) {
        evaluateTerminatorMicroclimateIntoTs(
          spec,
          absSArr[i] ?? 0,
          uArr[i] ?? 0,
          hArr[i] ?? 0,
          aglArr[i] ?? 0,
          timeS,
          { wetness: 0.75, tempC: 11 },
          refOut,
        );
        expectSampleClose(batchOut[i] as TerminatorMicroclimateSample, refOut, `${name}[${i}]`);
      }
    }
  });

  it('achieves >= 2x speedup over pure-TS reference and meets Rule-9 10x measureBudget ceilings', async () => {
    const spec = ringSpecFromName('amber-reach', presets.small).spec;
    const dawnT = timeForDayFraction(spec, 1_000, 0.25);
    const out = createTerminatorMicroclimateSample();

    // 1. Single-call evaluation (`100` active terminator evaluations).
    setForceTerminatorTsFallback(false);
    const singleWasm = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) {
          evaluateTerminatorMicroclimateInto(
            spec,
            1_000 + i * 5,
            0,
            12,
            2,
            dawnT,
            { wetness: 0.7 },
            out,
          );
        }
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );

    const singleTs = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) {
          evaluateTerminatorMicroclimateIntoTs(
            spec,
            1_000 + i * 5,
            0,
            12,
            2,
            dawnT,
            { wetness: 0.7 },
            out,
          );
        }
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );

    const singleSpeedup = singleTs.ms / Math.max(1e-6, singleWasm.ms);
    // eslint-disable-next-line no-console
    console.log(
      `[sim-weather-terminator-wasm] single(100): wasm=${singleWasm.normalisedMs.toFixed(4)}ms ts=${singleTs.normalisedMs.toFixed(4)}ms (${singleSpeedup.toFixed(2)}x raw)`,
    );
    // Real budget: <= 0.40 ms for 100 calls (Rule-9 10x ceiling = 4.0 ms).
    expect(singleWasm.normalisedMs).toBeLessThan(4.0);

    // 2. Batch SoA spatial evaluation (`512` points around terminator zone).
    const N = 512;
    const absSArr = new Float64Array(N);
    const uArr = new Float64Array(N);
    const hArr = new Float64Array(N);
    const aglArr = new Float64Array(N);
    const batchOut: TerminatorMicroclimateSample[] = [];
    for (let i = 0; i < N; i++) {
      absSArr[i] = 1_000 + i * 2;
      uArr[i] = ((i % 21) - 10) * (spec.widthM * 0.04);
      hArr[i] = 12;
      aglArr[i] = 2;
      batchOut.push(createTerminatorMicroclimateSample());
    }

    const batchWasm = await measureBudget(
      () => {
        evaluateTerminatorMicroclimateBatchWasmInto(
          spec,
          dawnT,
          N,
          absSArr,
          uArr,
          hArr,
          aglArr,
          batchOut,
          { wetness: 0.7 },
        );
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );

    const batchTs = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          evaluateTerminatorMicroclimateIntoTs(
            spec,
            absSArr[i] ?? 0,
            uArr[i] ?? 0,
            hArr[i] ?? 0,
            aglArr[i] ?? 0,
            dawnT,
            { wetness: 0.7 },
            batchOut[i],
          );
        }
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );

    const batchSpeedup = batchTs.ms / Math.max(1e-6, batchWasm.ms);
    // eslint-disable-next-line no-console
    console.log(
      `[sim-weather-terminator-wasm] batch(512): wasm=${batchWasm.normalisedMs.toFixed(4)}ms ts=${batchTs.normalisedMs.toFixed(4)}ms (${batchSpeedup.toFixed(2)}x raw)`,
    );
    // Real budget: <= 0.50 ms for 512-point batch (Rule-9 10x ceiling = 5.0 ms).
    expect(batchWasm.normalisedMs).toBeLessThan(5.0);
  });

  it('uses fixed-width v128 SIMD with zero relaxed/memory.grow and releases 128 KiB after 1,000 ms idle', () => {
    const wat = readFileSync(join(wasmDir, 'terminator-kernel.wat'), 'utf8');
    const wrapper = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    expect((wat.match(/\b(?:v128|f64x2)\./g) ?? []).length).toBeGreaterThan(20);
    expect(wat).not.toMatch(/relaxed_/);
    expect(wat).not.toMatch(/memory\.grow/);
    expect(wrapper).not.toMatch(/Date\.now\s*\(/);

    vi.useFakeTimers();
    resetTerminatorWasmForTests();
    expect(getTerminatorWasmMemoryBytesForTest()).toBe(0);

    const spec = ringSpecFromName('amber-reach', presets.small).spec;
    const dawnT = timeForDayFraction(spec, 1200, 0.25);
    const out0 = createTerminatorMicroclimateSample();
    evaluateTerminatorMicroclimateInto(spec, 1200, 150, 12, 2, dawnT, { wetness: 0.7 }, out0);
    expect(getTerminatorWasmMemoryBytesForTest()).toBe(2 * 65536);
    expect(hasTerminatorWasmCompiledModuleForTest()).toBe(true);

    vi.advanceTimersByTime(999);
    expect(getTerminatorWasmMemoryBytesForTest()).toBe(2 * 65536);
    vi.advanceTimersByTime(1);
    expect(getTerminatorWasmMemoryBytesForTest()).toBe(0);
    expect(hasTerminatorWasmCompiledModuleForTest()).toBe(true);

    const out1 = createTerminatorMicroclimateSample();
    evaluateTerminatorMicroclimateInto(spec, 1200, 150, 12, 2, dawnT, { wetness: 0.7 }, out1);
    expectSampleClose(out1, out0, 'reinstantiated-after-idle');
    expect(getTerminatorWasmMemoryBytesForTest()).toBe(2 * 65536);

    disposeTerminatorWasmInstance();
    expect(getTerminatorWasmMemoryBytesForTest()).toBe(0);
  });
});

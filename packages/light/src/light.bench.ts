// Apples-to-apples pure-TS vs. light-kernel.wasm lifecycle benchmark suite for @arcward/light (#5641).
// Measures Design 70 metrics: cold decode/compile/instantiate, linear memory residency (2 pages,
// bounded max 2, 1000ms idle-disposable), scalar (50k) and batch (1024) speedups across
// squares/orbital/artificial/faults, spectacle almanac timing, 0-ULP parity, and amortized break-even N_amortize.
import type { RingFault } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import {
  compileRingFaults,
  createLightSample,
  lightAtBatchWithFaultsInto,
  lightAtInto,
  lightUniforms,
  nextSpectacle,
  ringSpectacles,
  spectacleDayFraction,
} from './index.ts';
import { lightAtBatchInto } from './wasm/batch.ts';
import { LIGHT_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import { hasLightWasmRuntime, setForceLightTsFallback } from './wasm/runtime.ts';

interface WasmMemoryMeta {
  readonly rawBytes: number;
  readonly base64Bytes: number;
  readonly ownInitialPages: number;
  readonly ownMaxPages: number | null;
  readonly unboundedMemory: boolean;
}

function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function readLebU32(bytes: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let shift = 0;
  let p = pos;
  while (p < bytes.length) {
    const byte = bytes[p++] as number;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return [result >>> 0, p];
}

function parseWasmMemorySection(bytes: Uint8Array, base64Bytes: number): WasmMemoryMeta {
  let p = 8; // skip \0asm + version
  let ownInitialPages = 0;
  let ownMaxPages: number | null = null;
  while (p < bytes.length) {
    const id = bytes[p++] as number;
    const [secLen, nextP] = readLebU32(bytes, p);
    p = nextP;
    const end = p + secLen;
    if (id === 5) {
      // Memory section
      const [count, cP] = readLebU32(bytes, p);
      let mp = cP;
      if (count > 0) {
        const flags = bytes[mp++] as number;
        const [minP, p1] = readLebU32(bytes, mp);
        mp = p1;
        ownInitialPages = minP;
        if ((flags & 1) !== 0) {
          const [maxP] = readLebU32(bytes, mp);
          ownMaxPages = maxP;
        }
      }
      break;
    }
    p = end;
  }
  return {
    rawBytes: bytes.byteLength,
    base64Bytes,
    ownInitialPages,
    ownMaxPages,
    unboundedMemory: ownInitialPages > 0 && ownMaxPages === null,
  };
}

// Deterministic specs covering all three light schemes.
const SPEC_SQUARES = ringSpecFromName('light-bench-squares', {
  ...presets.great,
  light: 'squares',
}).spec;
const SPEC_ORBITAL = ringSpecFromName('light-bench-orbital', {
  ...presets.orbital,
  light: 'orbital',
}).spec;
const SPEC_ARTIFICIAL = ringSpecFromName('light-bench-artificial', {
  ...presets.bishop,
  light: 'artificial',
}).spec;

// 8 realistic shadow-plate faults spanning 20% of circumference for faulted batch & scalar tests.
const SQUARES_FAULTS: RingFault[] = Array.from({ length: 8 }, (_, idx) => ({
  id: `plate-fault-${idx}`,
  kind: 'shadow-plate',
  span: {
    startNorm: (idx * 0.125 + 0.02) % 1,
    lengthNorm: 0.025,
    plateIndex: idx,
    plateState: idx % 2 === 0 ? 'permanent-day' : 'permanent-night',
  },
  workNeeded: 100,
  site: { pos: { ts0: idx * 1000, s: 12, u: 0, h: 0 }, access: 'surface' },
}));
const COMPILED_SQUARES_FAULTS = compileRingFaults(SPEC_SQUARES, SQUARES_FAULTS);

const ARTIFICIAL_FAULTS: RingFault[] = Array.from({ length: 6 }, (_, idx) => ({
  id: `seg-fault-${idx}`,
  kind: 'light-segment',
  span: {
    startNorm: idx / 24,
    lengthNorm: 1 / 24,
    segmentIndex: idx * 3,
  },
  workNeeded: 80,
  site: { pos: { ts0: idx * 50, s: 4, u: 0, h: 0 }, access: 'foundation' },
}));
const COMPILED_ARTIFICIAL_FAULTS = compileRingFaults(SPEC_ARTIFICIAL, ARTIFICIAL_FAULTS);

// Note: Under Vitest in Node, cross-file ESM imports go through Vite's module-runner getters
// (which adds per-call overhead on tight scalar loops); see docs/log/2026-12-13-gh-5641.md for
// paired plain-Node V8 TurboFan measurements alongside these Vitest suite runs.
const SCALAR_N = 5_000;
const SCALAR_PROJECT_SCALE = 50_000 / SCALAR_N;
const BATCH_N = 1024;
const TIME_S = 14_321.5;

const S_SCALAR = new Float64Array(SCALAR_N);
const U_SCALAR = new Float64Array(SCALAR_N);
const S_BATCH = new Float64Array(BATCH_N);
const U_BATCH = new Float64Array(BATCH_N);
{
  let st = 0x2468_ace1;
  const rnd = (): number => {
    st = (Math.imul(st, 1664525) + 1013904223) >>> 0;
    return st / 4294967296;
  };
  for (let i = 0; i < SCALAR_N; i++) {
    S_SCALAR[i] = rnd() * SPEC_SQUARES.circumferenceM;
    U_SCALAR[i] = (rnd() - 0.5) * SPEC_SQUARES.widthM * 0.8;
  }
  for (let i = 0; i < BATCH_N; i++) {
    S_BATCH[i] = (i / BATCH_N) * SPEC_SQUARES.circumferenceM;
    U_BATCH[i] = ((i % 32) / 31 - 0.5) * SPEC_SQUARES.widthM * 0.6;
  }
}

const OUT_DX_TS = new Float64Array(BATCH_N);
const OUT_DY_TS = new Float64Array(BATCH_N);
const OUT_DZ_TS = new Float64Array(BATCH_N);
const OUT_VIS_TS = new Float64Array(BATCH_N);
const OUT_SKY_TS = new Float64Array(BATCH_N);

const OUT_DX_W = new Float64Array(BATCH_N);
const OUT_DY_W = new Float64Array(BATCH_N);
const OUT_DZ_W = new Float64Array(BATCH_N);
const OUT_VIS_W = new Float64Array(BATCH_N);
const OUT_SKY_W = new Float64Array(BATCH_N);

const UNIFORM_BUF = new Float32Array(16);
let sink = 0;
let measuredColdTotalMs = 0.07;

test('light: cold decode/compile/instantiate lifecycle & linear-memory residency', async ({
  bench,
}) => {
  const bytes = decodeBase64Bytes(LIGHT_KERNEL_WASM_B64);
  const meta = parseWasmMemorySection(bytes, LIGHT_KERNEL_WASM_B64.length);
  expect(meta.rawBytes).toBeLessThanOrEqual(4096);
  expect(meta.ownInitialPages).toBe(2);
  expect(hasLightWasmRuntime()).toBe(true);

  const bDecode = bench('decodeBase64 (light-kernel)', () => {
    const b = decodeBase64Bytes(LIGHT_KERNEL_WASM_B64);
    sink += b.byteLength;
  });

  const bCompile = bench('WebAssembly.Module (light-kernel)', () => {
    const m = new WebAssembly.Module(bytes);
    sink += WebAssembly.Module.exports(m).length;
  });

  const compiledMod = new WebAssembly.Module(bytes);
  const bInst = bench('WebAssembly.Instance (light-kernel)', () => {
    const inst = new WebAssembly.Instance(compiledMod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    sink += mem.buffer.byteLength;
  });

  const r = await bench.compare(bDecode, bCompile, bInst, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const decodeMs = r.get('decodeBase64 (light-kernel)').latency.mean;
  const compileMs = r.get('WebAssembly.Module (light-kernel)').latency.mean;
  const instMs = r.get('WebAssembly.Instance (light-kernel)').latency.mean;
  measuredColdTotalMs = decodeMs + compileMs + instMs;
  const residentKiB1x = meta.ownInitialPages * 64;
  console.log(
    `[light-lifecycle] raw=${meta.rawBytes}B b64=${meta.base64Bytes}B pages=${meta.ownInitialPages}/${meta.ownMaxPages ?? 'unbounded'} (1x=${residentKiB1x}KiB, 2-thread=${residentKiB1x * 2}KiB) coldDecode=${decodeMs.toFixed(4)}ms coldCompile=${compileMs.toFixed(4)}ms coldInst=${instMs.toFixed(4)}ms coldTotal=${measuredColdTotalMs.toFixed(4)}ms`,
  );
  expect(sink).toBeGreaterThan(0);
});

test('light: scalar (5k sampled, 50k projected) pure-TS vs light-kernel.wasm across squares/orbital/artificial/faults', async ({
  bench,
}) => {
  const sampleTs = createLightSample();
  const sampleWasm = createLightSample();
  const _lightAtInto = lightAtInto;

  // 0-ULP parity verification across all three schemes + faults before timing.
  for (const [spec, faults] of [
    [SPEC_SQUARES, undefined],
    [SPEC_ORBITAL, undefined],
    [SPEC_ARTIFICIAL, undefined],
    [SPEC_SQUARES, COMPILED_SQUARES_FAULTS],
  ] as const) {
    for (let i = 0; i < 64; i++) {
      const s = S_BATCH[i] as number;
      const u = U_BATCH[i] as number;
      try {
        setForceLightTsFallback(true);
        _lightAtInto(spec, s, u, TIME_S, sampleTs, 0, faults);
        setForceLightTsFallback(false);
        _lightAtInto(spec, s, u, TIME_S, sampleWasm, 0, faults);
      } finally {
        setForceLightTsFallback(false);
      }
      expect(Object.is(sampleWasm.sunVisible, sampleTs.sunVisible)).toBe(true);
      expect(Object.is(sampleWasm.skyLight, sampleTs.skyLight)).toBe(true);
      expect(Object.is(sampleWasm.sunDirLocal[0], sampleTs.sunDirLocal[0])).toBe(true);
      expect(Object.is(sampleWasm.sunDirLocal[1], sampleTs.sunDirLocal[1])).toBe(true);
      expect(Object.is(sampleWasm.sunDirLocal[2], sampleTs.sunDirLocal[2])).toBe(true);
    }
  }

  const runScalar = (
    spec: typeof SPEC_SQUARES,
    forceTs: boolean,
    faults?: typeof COMPILED_SQUARES_FAULTS,
  ): void => {
    try {
      setForceLightTsFallback(forceTs);
      let acc = 0;
      for (let i = 0; i < SCALAR_N; i++) {
        _lightAtInto(
          spec,
          S_SCALAR[i] as number,
          U_SCALAR[i] as number,
          TIME_S,
          sampleTs,
          0,
          faults,
        );
        acc += sampleTs.sunVisible + sampleTs.skyLight;
      }
      sink += acc;
    } finally {
      setForceLightTsFallback(false);
    }
  };

  const runScalarMovingT = (spec: typeof SPEC_SQUARES, forceTs: boolean): void => {
    try {
      setForceLightTsFallback(forceTs);
      let acc = 0;
      for (let i = 0; i < SCALAR_N; i++) {
        _lightAtInto(
          spec,
          S_SCALAR[i] as number,
          U_SCALAR[i] as number,
          TIME_S + i * 0.01,
          sampleTs,
          0,
        );
        acc += sampleTs.sunVisible + sampleTs.skyLight;
      }
      sink += acc;
    } finally {
      setForceLightTsFallback(false);
    }
  };

  const runCached = (spec: typeof SPEC_SQUARES): void => {
    const s0 = S_SCALAR[0] as number;
    const u0 = U_SCALAR[0] as number;
    let acc = 0;
    for (let i = 0; i < SCALAR_N; i++) {
      _lightAtInto(spec, s0, u0, TIME_S, sampleTs, 0);
      acc += sampleTs.sunVisible + sampleTs.skyLight;
    }
    sink += acc;
  };

  // Note: scalar `squares`, `orbital`, and `artificial` (including faulted scalar) route directly
  // to pure TS per Design 70 (#6586, #6704), so both scalar rows execute the pure-TS path while
  // `lightAtBatchInto` exercises `light-kernel.wasm` SIMD for SoA batches.
  const r = await bench.compare(
    bench('squares 5k (scalar forced-ts)', () => runScalar(SPEC_SQUARES, true)),
    bench('squares 5k (scalar default-route)', () => runScalar(SPEC_SQUARES, false)),
    bench('squares 5k (cached)', () => runCached(SPEC_SQUARES)),
    bench('orbital 5k (scalar forced-ts)', () => runScalar(SPEC_ORBITAL, true)),
    bench('orbital 5k (scalar default-route)', () => runScalar(SPEC_ORBITAL, false)),
    bench('artificial 5k (scalar forced-ts)', () => runScalar(SPEC_ARTIFICIAL, true)),
    bench('artificial 5k (scalar default-route)', () => runScalar(SPEC_ARTIFICIAL, false)),
    bench('artificial 5k moving-t (scalar forced-ts)', () =>
      runScalarMovingT(SPEC_ARTIFICIAL, true),
    ),
    bench('artificial 5k moving-t (scalar default-route)', () =>
      runScalarMovingT(SPEC_ARTIFICIAL, false),
    ),
    bench('artificial 5k (cached)', () => runCached(SPEC_ARTIFICIAL)),
    bench('squares+8faults 5k (scalar forced-ts)', () =>
      runScalar(SPEC_SQUARES, true, COMPILED_SQUARES_FAULTS),
    ),
    bench('squares+8faults 5k (scalar default-route)', () =>
      runScalar(SPEC_SQUARES, false, COMPILED_SQUARES_FAULTS),
    ),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  for (const key of [
    'squares 5k',
    'orbital 5k',
    'artificial 5k',
    'artificial 5k moving-t',
    'squares+8faults 5k',
  ] as const) {
    const forcedTsMs = r.get(`${key} (scalar forced-ts)`).latency.mean * SCALAR_PROJECT_SCALE;
    const defaultMs = r.get(`${key} (scalar default-route)`).latency.mean * SCALAR_PROJECT_SCALE;
    const ratio = forcedTsMs / defaultMs;
    console.log(
      `[light-scalar-50k-proj] ${key.padEnd(22)} forcedTs=${forcedTsMs.toFixed(3)}ms defaultRoute=${defaultMs.toFixed(3)}ms ratio=${ratio.toFixed(2)}x`,
    );
  }
  expect(Number.isFinite(sink)).toBe(true);
});

test('light: batch (1024) pure-TS vs light-kernel.wasm (clean + faults) & spectacle/uniforms', async ({
  bench,
}) => {
  const _batch = lightAtBatchInto;
  const _batchFaults = lightAtBatchWithFaultsInto;
  const _uniforms = lightUniforms;

  // Verify 0-ULP batch parity (squares + faults, artificial + faults).
  for (const [spec, faults] of [
    [SPEC_SQUARES, COMPILED_SQUARES_FAULTS],
    [SPEC_ARTIFICIAL, COMPILED_ARTIFICIAL_FAULTS],
  ] as const) {
    try {
      setForceLightTsFallback(true);
      _batchFaults(
        spec,
        S_BATCH,
        U_BATCH,
        TIME_S,
        OUT_DX_TS,
        OUT_DY_TS,
        OUT_DZ_TS,
        OUT_VIS_TS,
        OUT_SKY_TS,
        BATCH_N,
        faults,
      );
      setForceLightTsFallback(false);
      _batchFaults(
        spec,
        S_BATCH,
        U_BATCH,
        TIME_S,
        OUT_DX_W,
        OUT_DY_W,
        OUT_DZ_W,
        OUT_VIS_W,
        OUT_SKY_W,
        BATCH_N,
        faults,
      );
    } finally {
      setForceLightTsFallback(false);
    }
    for (let i = 0; i < BATCH_N; i++) {
      expect(Object.is(OUT_VIS_W[i], OUT_VIS_TS[i])).toBe(true);
      expect(Object.is(OUT_SKY_W[i], OUT_SKY_TS[i])).toBe(true);
      expect(Object.is(OUT_DX_W[i], OUT_DX_TS[i])).toBe(true);
      expect(Object.is(OUT_DY_W[i], OUT_DY_TS[i])).toBe(true);
      expect(Object.is(OUT_DZ_W[i], OUT_DZ_TS[i])).toBe(true);
    }
  }

  const runBatch = (
    spec: typeof SPEC_SQUARES,
    forceTs: boolean,
    faults?: typeof COMPILED_SQUARES_FAULTS,
  ): void => {
    try {
      setForceLightTsFallback(forceTs);
      if (faults) {
        _batchFaults(
          spec,
          S_BATCH,
          U_BATCH,
          TIME_S,
          OUT_DX_W,
          OUT_DY_W,
          OUT_DZ_W,
          OUT_VIS_W,
          OUT_SKY_W,
          BATCH_N,
          faults,
        );
      } else {
        _batch(
          spec,
          S_BATCH,
          U_BATCH,
          TIME_S,
          OUT_DX_W,
          OUT_DY_W,
          OUT_DZ_W,
          OUT_VIS_W,
          OUT_SKY_W,
          BATCH_N,
        );
      }
      sink += (OUT_VIS_W[0] as number) + (OUT_SKY_W[BATCH_N - 1] as number);
    } finally {
      setForceLightTsFallback(false);
    }
  };

  const r = await bench.compare(
    bench('squares batch-1024 (TS)', () => runBatch(SPEC_SQUARES, true)),
    bench('squares batch-1024 (WASM)', () => runBatch(SPEC_SQUARES, false)),
    bench('orbital batch-1024 (TS)', () => runBatch(SPEC_ORBITAL, true)),
    bench('orbital batch-1024 (WASM)', () => runBatch(SPEC_ORBITAL, false)),
    bench('artificial batch-1024 (TS)', () => runBatch(SPEC_ARTIFICIAL, true)),
    bench('artificial batch-1024 (WASM)', () => runBatch(SPEC_ARTIFICIAL, false)),
    bench('faults batch-1024 (TS)', () => runBatch(SPEC_SQUARES, true, COMPILED_SQUARES_FAULTS)),
    bench('faults batch-1024 (WASM)', () => runBatch(SPEC_SQUARES, false, COMPILED_SQUARES_FAULTS)),
    bench('spectacle almanac (256x)', () => {
      let acc = 0;
      for (let i = 0; i < 256; i++) {
        const s = S_BATCH[i] as number;
        const ev = nextSpectacle(SPEC_SQUARES, s, TIME_S, 'eclipse');
        const all = ringSpectacles(SPEC_ORBITAL);
        acc += ev.waitS + spectacleDayFraction(SPEC_ARTIFICIAL, 'dawn') + all.length;
      }
      sink += acc;
    }),
    bench('lightUniforms pack (1024x)', () => {
      let acc = 0;
      for (let i = 0; i < 1024; i++) {
        _uniforms(SPEC_SQUARES, TIME_S + i, UNIFORM_BUF, 0, COMPILED_SQUARES_FAULTS);
        acc += UNIFORM_BUF[0] as number;
      }
      sink += acc;
    }),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  for (const label of ['squares', 'orbital', 'artificial', 'faults'] as const) {
    const tsMs = r.get(`${label} batch-1024 (TS)`).latency.mean;
    const wMs = r.get(`${label} batch-1024 (WASM)`).latency.mean;
    const speedup = tsMs / wMs;
    const savedMs = tsMs - wMs;
    const nAmortize =
      savedMs > 0 ? Math.ceil(measuredColdTotalMs / savedMs) : Number.POSITIVE_INFINITY;
    const verdict =
      speedup >= 2.0 && nAmortize <= 100
        ? 'WAT_KEEP'
        : speedup > 1.0
          ? 'BORDERLINE_KEEP_OR_ALGO_TS_FIRST'
          : 'JS_WINS_REVERT';
    console.log(
      `[light-batch-1024] ${label.padEnd(11)} ts=${tsMs.toFixed(4)}ms wasm=${wMs.toFixed(4)}ms speedup=${speedup.toFixed(2)}x saved=${(savedMs * 1e3).toFixed(1)}us/batch N_amortize=${Number.isFinite(nAmortize) ? nAmortize : 'INF'} verdict=${verdict}`,
    );
  }
  const specNs = (r.get('spectacle almanac (256x)').latency.mean * 1e6) / 256;
  const uniNs = (r.get('lightUniforms pack (1024x)').latency.mean * 1e6) / 1024;
  console.log(
    `[light-pure-ts] spectacle=${specNs.toFixed(1)} ns/op lightUniforms=${uniNs.toFixed(1)} ns/pack verdict=JS_WINS`,
  );
  expect(Number.isFinite(sink)).toBe(true);
});

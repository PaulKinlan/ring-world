// Pure benchmark & parity harness for Arcward's <= 4,096 B WAT/WASM kernels vs pure-TS
// fallbacks across @arcward/detmath, @arcward/noise, @arcward/worldgen, @arcward/sim, and @arcward/audio.
// Imports strictly from public package barrels (plus @arcward/detmath's workerd TS entry).
import { renderMusicBloomToBuffers, musicProfileFromRing } from '../../packages/audio/src/index.ts';
import type { RingSpec, TileData } from '../../packages/core/src/index.ts';
import {
  dexpBatch,
  dpowBatch,
  dsinBatch,
  getDetmathWasmModules,
} from '../../packages/detmath/src/index.ts';
import {
  dexpBatch as tsDexpBatch,
  dpowBatch as tsDpowBatch,
  dsinBatch as tsDsinBatch,
} from '../../packages/detmath/src/workerd.ts';
import {
  fbm2,
  fbm2Wasm,
  getNoiseFractalWasmBytes,
  getNoiseTileWasmBytes,
  getNoiseWasmModules,
  type Octaves,
  ridged2,
  ridged2Tile,
} from '../../packages/noise/src/index.ts';
import { presets, ringSpecFromName } from '../../packages/ringspec/src/index.ts';
import {
  clusterPresenceBeacons,
  type CraftControls,
  createCraftState,
  type PresenceHeartbeat,
  ringPosFromNorm,
  stepCraft,
} from '../../packages/sim/src/index.ts';
import { generateOverview, generateTile, ringContext } from '../../packages/worldgen/src/index.ts';

export const MAX_SYNC_WASM_BYTES = 4096;

export type KernelDomain = 'detmath' | 'noise' | 'worldgen' | 'sim' | 'audio';
export type WorkloadScale = 'fast' | 'heavy';

export interface BenchmarkSpec {
  readonly id: string;
  readonly domain: KernelDomain;
  readonly pkg: string;
  readonly kernelFile: string;
  readonly wasmBytes: number;
  readonly expectedImports: number;
  readonly importNote: string;
  readonly title: string;
  readonly workloadLabel: string;
  readonly maxAllowedDiff: number;
  readonly parityNote: string;
  readonly precision?: 'f64' | 'f32';
}

export interface BenchmarkMeasurement {
  readonly id: string;
  readonly spec: BenchmarkSpec;
  readonly wasmMs: number;
  readonly tsMs: number;
  readonly speedup: number;
  readonly maxAbsDiff: number;
  readonly maxUlpDiff: number;
  readonly parityPass: boolean;
  readonly samplesCompared: number;
  readonly tsMode: 'direct-ts' | 'isolated-fallback';
}

export interface WasmModuleAuditEntry {
  readonly id: string;
  readonly pkg: KernelDomain;
  readonly binaryName: string;
  readonly byteLength: number;
  readonly withinBudget: boolean;
  readonly importsCount: number;
  readonly importsList: readonly string[];
  readonly exportsCount: number;
  readonly liveInspected: boolean;
}

export interface IsolatedTsExecution {
  readonly tsMs: number;
  readonly values: Float64Array;
}

export interface IsolatedTsRunner {
  runBenchmark(id: string, scale: WorkloadScale, iters: number): Promise<IsolatedTsExecution>;
  dispose?(): void;
}

export const BENCHMARK_SPECS: readonly BenchmarkSpec[] = [
  {
    id: 'detmath-trig',
    domain: 'detmath',
    pkg: '@arcward/detmath',
    kernelFile: 'detmath-trig.wasm',
    wasmBytes: 1564,
    expectedImports: 2,
    importNote: '2 internal links (rem.mem, rem.rempio2)',
    title: 'dsinBatch(4096) vs fdlibm TS',
    workloadLabel: '4,096 float64 trig calls per batch',
    maxAllowedDiff: 0,
    parityNote: 'Bit-exact IEEE-754 fdlibm (0 ULP)',
  },
  {
    id: 'detmath-elem',
    domain: 'detmath',
    pkg: '@arcward/detmath',
    kernelFile: 'detmath-elem.wasm',
    wasmBytes: 3300,
    expectedImports: 0,
    importNote: 'Zero imports (self-contained)',
    title: 'dexpBatch(4096) vs fdlibm TS',
    workloadLabel: '4,096 float64 exp calls per batch',
    maxAllowedDiff: 0,
    parityNote: 'Bit-exact IEEE-754 fdlibm (0 ULP)',
  },
  {
    id: 'detmath-pow',
    domain: 'detmath',
    pkg: '@arcward/detmath',
    kernelFile: 'detmath-pow.wasm',
    wasmBytes: 2412,
    expectedImports: 0,
    importNote: 'Zero imports (self-contained)',
    title: 'dpowBatch(4096) vs fdlibm TS',
    workloadLabel: '4,096 float64 pow(x, y) calls per batch',
    maxAllowedDiff: 0,
    parityNote: 'Bit-exact IEEE-754 fdlibm (0 ULP)',
  },
  {
    id: 'noise-fractal',
    domain: 'noise',
    pkg: '@arcward/noise',
    kernelFile: 'noise-fractal.wasm',
    wasmBytes: 3451,
    expectedImports: 0,
    importNote: 'Zero imports (self-contained)',
    title: 'fbm2Wasm vs scalar fbm2',
    workloadLabel: '2,048 8-octave periodic 2D fBm samples',
    maxAllowedDiff: 0,
    parityNote: 'Bit-identical float64 output (0 ULP)',
  },
  {
    id: 'noise-tile',
    domain: 'noise',
    pkg: '@arcward/noise',
    kernelFile: 'noise-tile.wasm',
    wasmBytes: 1986,
    expectedImports: 5,
    importNote: '5 internal links (base.* lattice helpers)',
    title: 'ridged2Tile(65x65) vs scalar ridged2',
    workloadLabel: '4,225 texel 8-octave ridged noise tile',
    maxAllowedDiff: 0,
    parityNote: 'Bit-identical float64 output (0 ULP)',
  },
  {
    id: 'worldgen-overview',
    domain: 'worldgen',
    pkg: '@arcward/worldgen',
    kernelFile: 'overview-kernel.wasm',
    wasmBytes: 2778,
    expectedImports: 0,
    importNote: 'Zero imports (self-contained)',
    title: 'generateOverview(256x32) WASM vs TS',
    workloadLabel: '8,192 ring overview texels (heights + RGBA8)',
    maxAllowedDiff: 0,
    parityNote: 'Bit-identical height & albedo output (0 ULP)',
  },
  {
    id: 'worldgen-terrain',
    domain: 'worldgen',
    pkg: '@arcward/worldgen',
    kernelFile: 'terrain-kernel.wasm',
    wasmBytes: 3908,
    expectedImports: 1,
    importNote: '1 internal link (env.dsin)',
    title: 'generateTile(67x67) WASM vs TS',
    workloadLabel: 'Full terrain tile (4,489 heights + 4,225 mats)',
    maxAllowedDiff: 0,
    parityNote: 'Bit-identical terrain heights & materials (0 ULP)',
  },
  {
    id: 'sim-craft',
    domain: 'sim',
    pkg: '@arcward/sim',
    kernelFile: 'craft-kernel.wasm',
    wasmBytes: 3715,
    expectedImports: 0,
    importNote: 'Zero imports (self-contained)',
    title: 'stepCraft (Flycycle RK2) WASM vs TS',
    workloadLabel: '600 fixed 1/60s RK2 boost-hover ticks',
    maxAllowedDiff: 1e-11,
    parityNote: 'Fixed-tick RK2 kinematics (< 1e-11)',
  },
  {
    id: 'sim-presence',
    domain: 'sim',
    pkg: '@arcward/sim',
    kernelFile: 'presence-kernel.wasm',
    wasmBytes: 1186,
    expectedImports: 0,
    importNote: 'Zero imports (self-contained)',
    title: 'clusterPresenceBeacons(1024) WASM vs TS',
    workloadLabel: '1,024 ring presence heartbeats -> arch clusters',
    maxAllowedDiff: 1e-10,
    parityNote: 'Exact chord distance & angular projection (< 1e-10 m)',
  },
  {
    id: 'audio-music',
    domain: 'audio',
    pkg: '@arcward/audio',
    kernelFile: 'music-kernel.wasm',
    wasmBytes: 2169,
    expectedImports: 0,
    importNote: 'Zero imports (self-contained)',
    title: 'renderMusicBloomToBuffers WASM vs TS',
    workloadLabel: '24,000 stereo frames (0.5 s @ 48 kHz)',
    maxAllowedDiff: 1e-4,
    parityNote: 'Zero-alloc stereo Float32 DSP parity (< 1e-4)',
    precision: 'f32',
  },
];

const f64ScratchBuf = new ArrayBuffer(8);
const f64View = new Float64Array(f64ScratchBuf);
const u64View = new BigInt64Array(f64ScratchBuf);
const f32ScratchBuf = new ArrayBuffer(4);
const f32View = new Float32Array(f32ScratchBuf);
const i32View = new Int32Array(f32ScratchBuf);

/** IEEE-754 float64 ULP distance (0 means identical bits or -0/+0). */
export function float64UlpDiff(a: number, b: number): number {
  if (a === b) return 0;
  if (Number.isNaN(a) && Number.isNaN(b)) return 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.POSITIVE_INFINITY;
  f64View[0] = a;
  let ia = u64View[0] ?? 0n;
  if (ia < 0n) ia = (1n << 63n) - ia;
  f64View[0] = b;
  let ib = u64View[0] ?? 0n;
  if (ib < 0n) ib = (1n << 63n) - ib;
  const diff = ia >= ib ? ia - ib : ib - ia;
  return diff > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(diff);
}

/** IEEE-754 float32 ULP distance for Float32Array outputs (0 means identical f32 bits). */
export function float32UlpDiff(a: number, b: number): number {
  const fa = Math.fround(a);
  const fb = Math.fround(b);
  if (fa === fb) return 0;
  if (Number.isNaN(fa) && Number.isNaN(fb)) return 0;
  if (!Number.isFinite(fa) || !Number.isFinite(fb)) return Number.POSITIVE_INFINITY;
  f32View[0] = fa;
  let ia = i32View[0] ?? 0;
  if (ia < 0) ia = 0x8000_0000 - ia;
  f32View[0] = fb;
  let ib = i32View[0] ?? 0;
  if (ib < 0) ib = 0x8000_0000 - ib;
  return Math.abs(ia - ib);
}

export function compareFloat64Parity(
  a: Float64Array,
  b: Float64Array,
  precision: 'f64' | 'f32' = 'f64',
): { readonly maxAbsDiff: number; readonly maxUlpDiff: number; readonly samples: number } {
  const n = Math.min(a.length, b.length);
  let maxAbsDiff = 0;
  let maxUlpDiff = 0;
  const ulpFn = precision === 'f32' ? float32UlpDiff : float64UlpDiff;
  for (let i = 0; i < n; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (Number.isNaN(va) !== Number.isNaN(vb)) {
      return {
        maxAbsDiff: Number.POSITIVE_INFINITY,
        maxUlpDiff: Number.POSITIVE_INFINITY,
        samples: n,
      };
    }
    const d = Math.abs(va - vb);
    if (d > maxAbsDiff) maxAbsDiff = d;
    const ulp = ulpFn(va, vb);
    if (ulp > maxUlpDiff) maxUlpDiff = ulp;
  }
  return { maxAbsDiff, maxUlpDiff, samples: n };
}

/** Deterministic workload fixture inputs shared by WASM and isolated Pure-TS runners. */
export interface SharedWorkloadInputs {
  readonly trigIn: Float64Array;
  readonly elemIn: Float64Array;
  readonly powA: Float64Array;
  readonly powB: Float64Array;
  readonly noiseOct: Octaves;
  readonly noiseXs: Float64Array;
  readonly noiseYs: Float64Array;
  readonly smallRingSpec: RingSpec;
  readonly craftInitControls: readonly CraftControls[];
  readonly presenceHeartbeats: readonly PresenceHeartbeat[];
}

let cachedInputs: SharedWorkloadInputs | null = null;

export function getSharedWorkloadInputs(): SharedWorkloadInputs {
  if (cachedInputs) return cachedInputs;

  const detN = 4096;
  const trigIn = new Float64Array(detN);
  const elemIn = new Float64Array(detN);
  const powA = new Float64Array(detN);
  const powB = new Float64Array(detN);
  for (let i = 0; i < detN; i++) {
    trigIn[i] = (i - 2048) * 0.0173;
    elemIn[i] = ((i % 400) - 200) * 0.045;
    powA[i] = 0.25 + (i % 128) * 0.07;
    powB[i] = -1.5 + (i % 64) * 0.09;
  }

  const noiseOct: Octaves = {
    octaves: 8,
    lacunarity: 2,
    gain: 0.5,
    firstPeriodX: 16,
    firstPeriodY: 16,
  };
  const noiseN = 2048;
  const noiseXs = new Float64Array(noiseN);
  const noiseYs = new Float64Array(noiseN);
  for (let i = 0; i < noiseN; i++) {
    noiseXs[i] = (i % 64) * 0.125;
    noiseYs[i] = Math.floor(i / 64) * 0.125;
  }

  const smallOverride = presets.small ?? { ringClass: 'small' };
  const smallRingSpec = ringSpecFromName('bench-ring-small', smallOverride).spec;

  const craftInitControls: CraftControls[] = [
    {
      forward: 1,
      strafe: 0.25,
      ascend: true,
      descend: false,
      boost: true,
      boostPressed: true,
      yaw: 0.15,
      pitch: 0.05,
    },
    {
      forward: 0.85,
      strafe: -0.2,
      ascend: false,
      descend: false,
      boost: true,
      boostPressed: false,
      yaw: 0.22,
      pitch: 0.02,
    },
  ];

  const heartbeats: PresenceHeartbeat[] = [];
  const activities = ['walking', 'gliding', 'camped', 'rally'] as const;
  for (let i = 0; i < 1024; i++) {
    const sNorm = ((i * 0.61803398875) % 1 + 1) % 1;
    const uNorm = ((i * 37) % 200) / 100 - 1;
    heartbeats.push({
      sector: `sec-${i % 16}`,
      sNorm,
      uNorm,
      activity: activities[i % activities.length] ?? 'gliding',
      updatedSimS: 1000 - (i % 15),
      count: 1 + (i % 4),
    });
  }

  cachedInputs = {
    trigIn,
    elemIn,
    powA,
    powB,
    noiseOct,
    noiseXs,
    noiseYs,
    smallRingSpec,
    craftInitControls,
    presenceHeartbeats: heartbeats,
  };
  return cachedInputs;
}

export function extractOverviewValues(heights: Float32Array, albedo: Uint8Array): Float64Array {
  const step = 4;
  const count = Math.floor(heights.length / step);
  const out = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    const idx = i * step;
    out[i * 2] = heights[idx] ?? 0;
    out[i * 2 + 1] =
      (albedo[idx * 4] ?? 0) +
      (albedo[idx * 4 + 1] ?? 0) * 256 +
      (albedo[idx * 4 + 3] ?? 0) * 65536;
  }
  return out;
}

export function extractTileValues(tile: TileData): Float64Array {
  const step = 3;
  const hLen = Math.floor(tile.heights.length / step);
  const mLen = Math.floor(tile.material.length / step);
  const out = new Float64Array(hLen + mLen);
  for (let i = 0; i < hLen; i++) {
    out[i] = tile.heights[i * step] ?? 0;
  }
  for (let i = 0; i < mLen; i++) {
    out[hLen + i] = tile.material[i * step] ?? 0;
  }
  return out;
}

export function measureSyncMs(now: () => number, fn: () => void, iters: number): number {
  fn();
  const t0 = now();
  for (let i = 0; i < iters; i++) fn();
  const elapsed = Math.max(0.0001, now() - t0);
  return elapsed / iters;
}

/**
 * Inspects real compiled `WebAssembly.Module` instances exported by @arcward/detmath and
 * @arcward/noise via `WebAssembly.Module.imports(mod)` & `WebAssembly.Module.exports(mod)`,
 * combined with checked-in metadata for encapsulated worldgen/sim/audio kernels.
 */
export function auditLiveWasmModules(): readonly WasmModuleAuditEntry[] {
  const entries: WasmModuleAuditEntry[] = [];

  try {
    const detMods = getDetmathWasmModules();
    const detMeta: ReadonlyArray<
      readonly [id: string, name: string, mod: WebAssembly.Module, bytes: number]
    > = [
      ['detmath-elem', 'detmath-elem.wasm', detMods.elem, 3300],
      ['detmath-pow', 'detmath-pow.wasm', detMods.pow, 2412],
      ['detmath-rempio2', 'detmath-rempio2.wasm', detMods.rempio2, 3067],
      ['detmath-trig', 'detmath-trig.wasm', detMods.trig, 1564],
    ];
    for (const [id, binaryName, mod, bytes] of detMeta) {
      const imps = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      const exps = WebAssembly.Module.exports(mod);
      entries.push({
        id,
        pkg: 'detmath',
        binaryName,
        byteLength: bytes,
        withinBudget: bytes <= MAX_SYNC_WASM_BYTES,
        importsCount: imps.length,
        importsList: imps,
        exportsCount: exps.length,
        liveInspected: true,
      });
    }
  } catch {
    // WebAssembly unavailable in current runtime.
  }

  try {
    const noiseMods = getNoiseWasmModules();
    if (noiseMods) {
      const fractalBytes = getNoiseFractalWasmBytes().byteLength;
      const tileBytes = getNoiseTileWasmBytes().byteLength;
      const fImps = WebAssembly.Module.imports(noiseMods.fractal).map(
        (imp) => `${imp.module}.${imp.name}`,
      );
      const tImps = WebAssembly.Module.imports(noiseMods.tile).map(
        (imp) => `${imp.module}.${imp.name}`,
      );
      entries.push(
        {
          id: 'noise-fractal',
          pkg: 'noise',
          binaryName: 'noise-fractal.wasm',
          byteLength: fractalBytes,
          withinBudget: fractalBytes <= MAX_SYNC_WASM_BYTES,
          importsCount: fImps.length,
          importsList: fImps,
          exportsCount: WebAssembly.Module.exports(noiseMods.fractal).length,
          liveInspected: true,
        },
        {
          id: 'noise-tile',
          pkg: 'noise',
          binaryName: 'noise-tile.wasm',
          byteLength: tileBytes,
          withinBudget: tileBytes <= MAX_SYNC_WASM_BYTES,
          importsCount: tImps.length,
          importsList: tImps,
          exportsCount: WebAssembly.Module.exports(noiseMods.tile).length,
          liveInspected: true,
        },
      );
    }
  } catch {
    // WebAssembly unavailable in current runtime.
  }

  for (const spec of BENCHMARK_SPECS) {
    if (entries.some((e) => e.binaryName === spec.kernelFile)) continue;
    entries.push({
      id: spec.id,
      pkg: spec.domain,
      binaryName: spec.kernelFile,
      byteLength: spec.wasmBytes,
      withinBudget: spec.wasmBytes <= MAX_SYNC_WASM_BYTES,
      importsCount: spec.expectedImports,
      importsList: spec.expectedImports === 0 ? [] : [spec.importNote],
      exportsCount: 0,
      liveInspected: false,
    });
  }

  return entries;
}

export function iterationCountFor(id: string, scale: WorkloadScale): number {
  const mul = scale === 'heavy' ? 4 : 1;
  switch (id) {
    case 'detmath-trig':
    case 'detmath-elem':
    case 'detmath-pow':
      return 24 * mul;
    case 'noise-fractal':
    case 'noise-tile':
    case 'sim-presence':
      return 12 * mul;
    case 'sim-craft':
      return 6 * mul;
    case 'worldgen-overview':
    case 'worldgen-terrain':
    case 'audio-music':
      return 4 * mul;
    default:
      return 4 * mul;
  }
}

export async function runKernelBenchmark(
  id: string,
  opts: {
    readonly scale?: WorkloadScale;
    readonly now?: () => number;
    readonly isolatedTsRunner?: IsolatedTsRunner;
  } = {},
): Promise<BenchmarkMeasurement> {
  const spec = BENCHMARK_SPECS.find((s) => s.id === id);
  if (!spec) {
    throw new RangeError(`Unknown benchmark id: ${id}`);
  }
  const scale = opts.scale ?? 'fast';
  const now = opts.now ?? (() => performance.now());
  const iters = iterationCountFor(id, scale);
  const inputs = getSharedWorkloadInputs();

  if (id === 'detmath-trig') {
    const outW = new Float64Array(inputs.trigIn.length);
    const outT = new Float64Array(inputs.trigIn.length);
    const wasmMs = measureSyncMs(now, () => dsinBatch(inputs.trigIn, outW), iters);
    const tsMs = measureSyncMs(now, () => tsDsinBatch(inputs.trigIn, outT), iters);
    const parity = compareFloat64Parity(outW, outT);
    return {
      id,
      spec,
      wasmMs,
      tsMs,
      speedup: tsMs / wasmMs,
      maxAbsDiff: parity.maxAbsDiff,
      maxUlpDiff: parity.maxUlpDiff,
      parityPass: parity.maxAbsDiff <= spec.maxAllowedDiff,
      samplesCompared: parity.samples,
      tsMode: 'direct-ts',
    };
  }

  if (id === 'detmath-elem') {
    const outW = new Float64Array(inputs.elemIn.length);
    const outT = new Float64Array(inputs.elemIn.length);
    const wasmMs = measureSyncMs(now, () => dexpBatch(inputs.elemIn, outW), iters);
    const tsMs = measureSyncMs(now, () => tsDexpBatch(inputs.elemIn, outT), iters);
    const parity = compareFloat64Parity(outW, outT);
    return {
      id,
      spec,
      wasmMs,
      tsMs,
      speedup: tsMs / wasmMs,
      maxAbsDiff: parity.maxAbsDiff,
      maxUlpDiff: parity.maxUlpDiff,
      parityPass: parity.maxAbsDiff <= spec.maxAllowedDiff,
      samplesCompared: parity.samples,
      tsMode: 'direct-ts',
    };
  }

  if (id === 'detmath-pow') {
    const outW = new Float64Array(inputs.powA.length);
    const outT = new Float64Array(inputs.powA.length);
    const wasmMs = measureSyncMs(now, () => dpowBatch(inputs.powA, inputs.powB, outW), iters);
    const tsMs = measureSyncMs(now, () => tsDpowBatch(inputs.powA, inputs.powB, outT), iters);
    const parity = compareFloat64Parity(outW, outT);
    return {
      id,
      spec,
      wasmMs,
      tsMs,
      speedup: tsMs / wasmMs,
      maxAbsDiff: parity.maxAbsDiff,
      maxUlpDiff: parity.maxUlpDiff,
      parityPass: parity.maxAbsDiff <= spec.maxAllowedDiff,
      samplesCompared: parity.samples,
      tsMode: 'direct-ts',
    };
  }

  if (id === 'noise-fractal') {
    const n = inputs.noiseXs.length;
    const outW = new Float64Array(n);
    const outT = new Float64Array(n);
    const wasmMs = measureSyncMs(
      now,
      () => {
        for (let i = 0; i < n; i++) {
          outW[i] = fbm2Wasm(
            1337,
            inputs.noiseXs[i] ?? 0,
            inputs.noiseYs[i] ?? 0,
            inputs.noiseOct,
          );
        }
      },
      iters,
    );
    const tsMs = measureSyncMs(
      now,
      () => {
        for (let i = 0; i < n; i++) {
          outT[i] = fbm2(1337, inputs.noiseXs[i] ?? 0, inputs.noiseYs[i] ?? 0, inputs.noiseOct);
        }
      },
      iters,
    );
    const parity = compareFloat64Parity(outW, outT);
    return {
      id,
      spec,
      wasmMs,
      tsMs,
      speedup: tsMs / wasmMs,
      maxAbsDiff: parity.maxAbsDiff,
      maxUlpDiff: parity.maxUlpDiff,
      parityPass: parity.maxAbsDiff <= spec.maxAllowedDiff,
      samplesCompared: parity.samples,
      tsMode: 'direct-ts',
    };
  }

  if (id === 'noise-tile') {
    const size = 65;
    const outW = new Float64Array(size * size);
    const outT = new Float64Array(size * size);
    const wasmMs = measureSyncMs(
      now,
      () => ridged2Tile(1337, 0, 0, 0.125, 0.125, size, size, inputs.noiseOct, outW),
      iters,
    );
    const tsMs = measureSyncMs(
      now,
      () => {
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            outT[y * size + x] = ridged2(1337, x * 0.125, y * 0.125, inputs.noiseOct);
          }
        }
      },
      iters,
    );
    const parity = compareFloat64Parity(outW, outT);
    return {
      id,
      spec,
      wasmMs,
      tsMs,
      speedup: tsMs / wasmMs,
      maxAbsDiff: parity.maxAbsDiff,
      maxUlpDiff: parity.maxUlpDiff,
      parityPass: parity.maxAbsDiff <= spec.maxAllowedDiff,
      samplesCompared: parity.samples,
      tsMode: 'direct-ts',
    };
  }

  let wasmValues: Float64Array = new Float64Array(0);
  let wasmMs = 0;

  if (id === 'worldgen-overview') {
    const ctx = ringContext(inputs.smallRingSpec);
    let lastOv = generateOverview(ctx, 256, 32);
    wasmMs = measureSyncMs(
      now,
      () => {
        lastOv = generateOverview(ctx, 256, 32);
      },
      iters,
    );
    wasmValues = extractOverviewValues(lastOv.heights, lastOv.albedo);
  } else if (id === 'worldgen-terrain') {
    const ctx = ringContext(inputs.smallRingSpec);
    const key = { level: 0, ts: 42, tu: 0 } as const;
    let lastTile = generateTile(ctx, key);
    wasmMs = measureSyncMs(
      now,
      () => {
        lastTile = generateTile(ctx, key);
      },
      iters,
    );
    wasmValues = extractTileValues(lastTile);
  } else if (id === 'sim-craft') {
    const ring = inputs.smallRingSpec;
    const startPos = ringPosFromNorm(ring, 0.125, 0.05, 8);
    const c0 = inputs.craftInitControls[0] as CraftControls;
    const c1 = inputs.craftInitControls[1] as CraftControls;
    const runCraft = (): Float64Array => {
      let state = createCraftState(startPos, ring.circumferenceM, 'flycycle');
      for (let t = 0; t < 600; t++) {
        state = stepCraft(state, ring, null, null, t === 0 ? c0 : c1, 1 / 60);
      }
      return new Float64Array([
        state.pos.ts0,
        state.pos.s,
        state.pos.u,
        state.pos.h,
        state.velS,
        state.velU,
        state.velH,
        state.energy,
        state.effectiveG,
      ]);
    };
    wasmMs = measureSyncMs(
      now,
      () => {
        wasmValues = runCraft();
      },
      iters,
    );
  } else if (id === 'sim-presence') {
    const ring = inputs.smallRingSpec;
    const viewer = ringPosFromNorm(ring, 0.25, 0, 120);
    const runPresence = (): Float64Array => {
      const clusters = clusterPresenceBeacons(ring, viewer, inputs.presenceHeartbeats, {
        simTimeS: 1000,
      });
      const out = new Float64Array(clusters.length * 4);
      for (let i = 0; i < clusters.length; i++) {
        const cl = clusters[i];
        if (!cl) continue;
        out[i * 4] = cl.phiRad;
        out[i * 4 + 1] = cl.uNorm;
        out[i * 4 + 2] = cl.chordDistanceM;
        out[i * 4 + 3] = cl.count;
      }
      return out;
    };
    wasmMs = measureSyncMs(
      now,
      () => {
        wasmValues = runPresence();
      },
      iters,
    );
  } else if (id === 'audio-music') {
    const profile = musicProfileFromRing(inputs.smallRingSpec);
    const runAudio = (): Float64Array => {
      const res = renderMusicBloomToBuffers(profile, 'overlook', 48_000, 0.5);
      const stride = 64;
      const n = Math.floor(res.left.length / stride);
      const out = new Float64Array(n * 2);
      for (let i = 0; i < n; i++) {
        out[i * 2] = res.left[i * stride] ?? 0;
        out[i * 2 + 1] = res.right[i * stride] ?? 0;
      }
      return out;
    };
    wasmMs = measureSyncMs(
      now,
      () => {
        wasmValues = runAudio();
      },
      iters,
    );
  }

  if (!opts.isolatedTsRunner) {
    throw new Error(`Isolated Pure-TS runner required for benchmark '${id}'`);
  }
  const tsRes = await opts.isolatedTsRunner.runBenchmark(id, scale, iters);
  const parity = compareFloat64Parity(wasmValues, tsRes.values, spec.precision ?? 'f64');
  return {
    id,
    spec,
    wasmMs,
    tsMs: tsRes.tsMs,
    speedup: tsRes.tsMs / wasmMs,
    maxAbsDiff: parity.maxAbsDiff,
    maxUlpDiff: parity.maxUlpDiff,
    parityPass:
      parity.samples > 0 &&
      Number.isFinite(parity.maxAbsDiff) &&
      parity.maxAbsDiff <= spec.maxAllowedDiff,
    samplesCompared: parity.samples,
    tsMode: 'isolated-fallback',
  };
}

export async function runAllBenchmarks(
  opts: {
    readonly domain?: KernelDomain | 'all';
    readonly scale?: WorkloadScale;
    readonly now?: () => number;
    readonly isolatedTsRunner?: IsolatedTsRunner;
    readonly onProgress?: (done: number, total: number, latest: BenchmarkMeasurement) => void;
  } = {},
): Promise<readonly BenchmarkMeasurement[]> {
  const domain = opts.domain ?? 'all';
  const specs =
    domain === 'all' ? BENCHMARK_SPECS : BENCHMARK_SPECS.filter((s) => s.domain === domain);
  const results: BenchmarkMeasurement[] = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    if (!spec) continue;
    const measurement = await runKernelBenchmark(spec.id, opts);
    results.push(measurement);
    opts.onProgress?.(i + 1, specs.length, measurement);
  }
  return results;
}

export function geometricMeanSpeedup(results: readonly BenchmarkMeasurement[]): number {
  if (results.length === 0) return 0;
  let logSum = 0;
  let count = 0;
  for (const r of results) {
    if (Number.isFinite(r.speedup) && r.speedup > 0) {
      logSum += Math.log(r.speedup);
      count++;
    }
  }
  return count > 0 ? Math.exp(logSum / count) : 0;
}

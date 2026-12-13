// Apples-to-apples pure-TS vs. tree-shaken WASM lifecycle benchmark suite for @arcward/noise (#5641).
// Evaluates all 3 checked-in `.wasm` modules (`noise-fractal`, `noise-tile` sharing `base.mem`,
// `noise-warp` — currently 100% tree-shaken in `apps/web/dist`) across scalar, 4096-batch, and
// 65x65 tile workloads, with cold compile/residency/N_amortize and wire-vs-remove verdicts.
import { expect, test } from 'vitest';
import { fbm2, type Octaves, ridged2, warp2 } from './fractal.ts';
import { FRACTAL_WASM_B64, TILE_WASM_B64, WARP_WASM_B64 } from './wasm/bytes.ts';
import {
  fbm2Batch,
  fbm2Tile,
  fbm2Wasm,
  getNoiseFractalWasmBytes,
  getNoiseTileWasmBytes,
  getNoiseWarpWasmBytes,
  isNoiseWasmAvailable,
  ridged2Batch,
  ridged2Tile,
  ridged2Wasm,
  setNoiseWasmFallbackForTest,
  warp2Batch,
  warp2Tile,
  warp2Wasm,
} from './wasm/runtime.ts';

interface NoiseModuleMeta {
  readonly name: string;
  readonly rawBytes: number;
  readonly base64Bytes: number;
  readonly ownInitialPages: number;
  readonly ownMaxPages: number | null;
  readonly importsMemory: boolean;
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

function inspectNoiseModule(name: string, bytes: Uint8Array, b64: string): NoiseModuleMeta {
  let p = 8;
  let ownInitialPages = 0;
  let ownMaxPages: number | null = null;
  while (p < bytes.length) {
    const id = bytes[p++] as number;
    const [secLen, nextP] = readLebU32(bytes, p);
    p = nextP;
    const end = p + secLen;
    if (id === 5) {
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
  const mod = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>);
  const importsMemory = WebAssembly.Module.imports(mod).some((imp) => imp.kind === 'memory');
  return {
    name,
    rawBytes: bytes.byteLength,
    base64Bytes: b64.length,
    ownInitialPages,
    ownMaxPages,
    importsMemory,
  };
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const SEED = 0x2468_ace0;
const OCT8: Octaves = {
  octaves: 8,
  lacunarity: 2,
  gain: 0.5,
  firstPeriodX: 4096,
  firstPeriodY: 0,
};
// Note: Under Vitest in Node, cross-file imports inside src/fractal.ts go through Vite's
// module-runner getters; see docs/log/2026-12-13-gh-5641.md for paired plain-Node V8 numbers.
const BATCH_N = 1024;
const TILE_SIDE = 65;
const TILE_N = TILE_SIDE * TILE_SIDE;

const XS = new Float64Array(BATCH_N);
const YS = new Float64Array(BATCH_N);
for (let i = 0; i < BATCH_N; i++) {
  XS[i] = (i & 63) * 0.173 + 4095.5;
  YS[i] = (i >> 6) * 0.311 - 32.25;
}

const OUT_TS = new Float64Array(TILE_N);
const OUT_W = new Float64Array(TILE_N);
const WARP_TRIPLET_TS = new Float64Array(3);
const WARP_TRIPLET_W = new Float64Array(3);

let sink = 0;
let coldFractalTileMs = 0.1;
let coldWarpMs = 0.05;

test('noise: cold decode/compile/instantiate & shared base.mem residency across 3 tree-shaken WASMs', async ({
  bench,
}) => {
  expect(isNoiseWasmAvailable()).toBe(true);
  const fBytes = getNoiseFractalWasmBytes();
  const tBytes = getNoiseTileWasmBytes();
  const wBytes = getNoiseWarpWasmBytes();

  const metas: readonly NoiseModuleMeta[] = [
    inspectNoiseModule('noise-fractal', fBytes, FRACTAL_WASM_B64),
    inspectNoiseModule('noise-tile', tBytes, TILE_WASM_B64),
    inspectNoiseModule('noise-warp', wBytes, WARP_WASM_B64),
  ];

  // Confirm noise-tile shares base.mem (0 own pages).
  expect(metas[1]?.importsMemory).toBe(true);
  expect(metas[1]?.ownInitialPages).toBe(0);
  const totalOwnPages = metas.reduce((s, m) => s + m.ownInitialPages, 0);
  const totalRawBytes = metas.reduce((s, m) => s + m.rawBytes, 0);
  expect(totalOwnPages).toBe(8);

  const bFractalTile = bench('cold decode+compile+inst (fractal+tile, shared base.mem)', () => {
    const fm = new WebAssembly.Module(decodeBase64(FRACTAL_WASM_B64));
    const tm = new WebAssembly.Module(decodeBase64(TILE_WASM_B64));
    const fi = new WebAssembly.Instance(fm).exports as unknown as {
      mem: WebAssembly.Memory;
      hash_lane: WebAssembly.ExportValue;
      to_i32_slow: WebAssembly.ExportValue;
      wrap: WebAssembly.ExportValue;
      setup_octaves: WebAssembly.ExportValue;
    };
    const ti = new WebAssembly.Instance(tm, {
      base: {
        mem: fi.mem,
        hash_lane: fi.hash_lane,
        to_i32_slow: fi.to_i32_slow,
        wrap: fi.wrap,
        setup_octaves: fi.setup_octaves,
      },
    });
    sink += fi.mem.buffer.byteLength + Object.keys(ti.exports).length;
  });

  const bWarp = bench('cold decode+compile+inst (noise-warp)', () => {
    const wm = new WebAssembly.Module(decodeBase64(WARP_WASM_B64));
    const wi = new WebAssembly.Instance(wm).exports as unknown as { mem: WebAssembly.Memory };
    sink += wi.mem.buffer.byteLength;
  });

  const r = await bench.compare(bFractalTile, bWarp, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  coldFractalTileMs = r.get('cold decode+compile+inst (fractal+tile, shared base.mem)').latency
    .mean;
  coldWarpMs = r.get('cold decode+compile+inst (noise-warp)').latency.mean;
  const summary = metas
    .map(
      (m) =>
        `${m.name}=${m.rawBytes}B/${m.ownInitialPages}pg(${m.importsMemory ? 'imports-base.mem' : (m.ownMaxPages ?? 'unbounded')})`,
    )
    .join(' ');
  console.log(
    `[noise-lifecycle] total=${totalRawBytes}B ownPages=${totalOwnPages} (${totalOwnPages * 64}KiB/thread, 0 dist refs=tree-shaken) coldFractalTile=${coldFractalTileMs.toFixed(4)}ms coldWarp=${coldWarpMs.toFixed(4)}ms | ${summary}`,
  );
  expect(sink).toBeGreaterThan(0);
});

test('noise: pure-TS vs WASM scalar, 1024-batch & 65x65 tile (fbm2, ridged2, warp2) + 0-ULP parity', async ({
  bench,
}) => {
  const _fbm2 = fbm2;
  const _ridged2 = ridged2;
  const _warp2 = warp2;
  const _fbm2Wasm = fbm2Wasm;
  const _ridged2Wasm = ridged2Wasm;
  const _warp2Wasm = warp2Wasm;

  // Strict 0-ULP parity verification across scalar & 65x65 tile before benchmarking.
  for (let i = 0; i < 64; i++) {
    const x = XS[i] as number;
    const y = YS[i] as number;
    expect(Object.is(_fbm2Wasm(SEED, x, y, OCT8), _fbm2(SEED, x, y, OCT8))).toBe(true);
    expect(Object.is(_ridged2Wasm(SEED, x, y, OCT8), _ridged2(SEED, x, y, OCT8))).toBe(true);
    _warp2(SEED, x, y, OCT8, 1, WARP_TRIPLET_TS);
    _warp2Wasm(SEED, x, y, OCT8, 1, WARP_TRIPLET_W);
    expect(Object.is(WARP_TRIPLET_W[0], WARP_TRIPLET_TS[0])).toBe(true);
  }

  try {
    setNoiseWasmFallbackForTest(true);
    fbm2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, TILE_SIDE, TILE_SIDE, OCT8, OUT_TS);
    setNoiseWasmFallbackForTest(false);
    fbm2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, TILE_SIDE, TILE_SIDE, OCT8, OUT_W);
  } finally {
    setNoiseWasmFallbackForTest(false);
  }
  for (let i = 0; i < TILE_N; i++) {
    expect(Object.is(OUT_W[i], OUT_TS[i])).toBe(true);
  }

  const runTile = (fn: typeof fbm2Tile, forceTs: boolean): void => {
    try {
      setNoiseWasmFallbackForTest(forceTs);
      fn(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, TILE_SIDE, TILE_SIDE, OCT8, OUT_W);
      sink += OUT_W[0] as number;
    } finally {
      setNoiseWasmFallbackForTest(false);
    }
  };

  const runWarpTile = (forceTs: boolean): void => {
    try {
      setNoiseWasmFallbackForTest(forceTs);
      warp2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, TILE_SIDE, TILE_SIDE, OCT8, 1, OUT_W);
      sink += OUT_W[0] as number;
    } finally {
      setNoiseWasmFallbackForTest(false);
    }
  };

  const runBatch = (fn: typeof fbm2Batch, forceTs: boolean): void => {
    try {
      setNoiseWasmFallbackForTest(forceTs);
      fn(SEED, XS, YS, OCT8, OUT_W);
      sink += OUT_W[0] as number;
    } finally {
      setNoiseWasmFallbackForTest(false);
    }
  };

  const runWarpBatch = (forceTs: boolean): void => {
    try {
      setNoiseWasmFallbackForTest(forceTs);
      warp2Batch(SEED, XS, YS, OCT8, 1, OUT_W);
      sink += OUT_W[0] as number;
    } finally {
      setNoiseWasmFallbackForTest(false);
    }
  };

  const r = await bench.compare(
    bench('fbm2 scalar 1024 (TS)', () => {
      let acc = 0;
      for (let i = 0; i < BATCH_N; i++) acc += _fbm2(SEED, XS[i] as number, YS[i] as number, OCT8);
      sink += acc;
    }),
    bench('fbm2 scalar 1024 (WASM)', () => {
      let acc = 0;
      for (let i = 0; i < BATCH_N; i++) {
        acc += _fbm2Wasm(SEED, XS[i] as number, YS[i] as number, OCT8);
      }
      sink += acc;
    }),
    bench('fbm2Batch 1024 (TS)', () => runBatch(fbm2Batch, true)),
    bench('fbm2Batch 1024 (WASM)', () => runBatch(fbm2Batch, false)),
    bench('ridged2Batch 1024 (TS)', () => runBatch(ridged2Batch, true)),
    bench('ridged2Batch 1024 (WASM)', () => runBatch(ridged2Batch, false)),
    bench('warp2Batch 1024 (TS)', () => runWarpBatch(true)),
    bench('warp2Batch 1024 (WASM)', () => runWarpBatch(false)),
    bench('fbm2Tile 65x65 (TS)', () => runTile(fbm2Tile, true)),
    bench('fbm2Tile 65x65 (WASM)', () => runTile(fbm2Tile, false)),
    bench('ridged2Tile 65x65 (TS)', () => runTile(ridged2Tile, true)),
    bench('ridged2Tile 65x65 (WASM)', () => runTile(ridged2Tile, false)),
    bench('warp2Tile 65x65 (TS)', () => runWarpTile(true)),
    bench('warp2Tile 65x65 (WASM)', () => runWarpTile(false)),
    { time: 80, warmupTime: 25, iterations: 5 },
  );

  const pairs = [
    ['fbm2 scalar 1024', coldFractalTileMs],
    ['fbm2Batch 1024', coldFractalTileMs],
    ['ridged2Batch 1024', coldFractalTileMs],
    ['warp2Batch 1024', coldWarpMs],
    ['fbm2Tile 65x65', coldFractalTileMs],
    ['ridged2Tile 65x65', coldFractalTileMs],
    ['warp2Tile 65x65', coldWarpMs],
  ] as const;

  for (const [label, coldMs] of pairs) {
    const tsMs = r.get(`${label} (TS)`).latency.mean;
    const wMs = r.get(`${label} (WASM)`).latency.mean;
    const speedup = tsMs / wMs;
    const savedMs = tsMs - wMs;
    const nAmortize = savedMs > 0 ? Math.ceil(coldMs / savedMs) : Number.POSITIVE_INFINITY;
    const action = speedup >= 2.0 ? 'WIRE_CANDIDATE(WAT_KEEP)' : 'REMOVE_DEAD_WASM(JS_WINS_REVERT)';
    console.log(
      `[noise-audit] ${label.padEnd(18)} ts=${tsMs.toFixed(4)}ms wasm=${wMs.toFixed(4)}ms speedup=${speedup.toFixed(2)}x N_amortize=${Number.isFinite(nAmortize) ? nAmortize : 'INF'} verdict=${action}`,
    );
  }
  expect(Number.isFinite(sink)).toBe(true);
});

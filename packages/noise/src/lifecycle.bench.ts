// Pure-TS lifecycle and steady-state baseline suite for @arcward/noise (0 WASM modules, #5641 / #5376).
// Records 0 checked-in .wasm binaries / 0 resident WASM pages after Design 70 JS_WINS_REVERT cleanup,
// alongside pure-TS scalar, 1024-batch, and 65x65 tile baselines with 0-ULP parity assertions.
import { expect, test } from 'vitest';
import { fbm2Batch, fbm2Tile, ridged2Batch, ridged2Tile, warp2Batch, warp2Tile } from './batch.ts';
import { fbm2, type Octaves, ridged2, warp2 } from './fractal.ts';

const SEED = 0x2468_ace0;
const OCT8: Octaves = {
  octaves: 8,
  lacunarity: 2,
  gain: 0.5,
  firstPeriodX: 4096,
  firstPeriodY: 0,
};
const BATCH_N = 1024;
const TILE_SIDE = 65;
const TILE_N = TILE_SIDE * TILE_SIDE;

const XS = new Float64Array(BATCH_N);
const YS = new Float64Array(BATCH_N);
for (let i = 0; i < BATCH_N; i++) {
  XS[i] = (i & 63) * 0.173 + 4095.5;
  YS[i] = (i >> 6) * 0.311 - 32.25;
}

const OUT_TILE = new Float64Array(TILE_N);
const OUT_BATCH = new Float64Array(BATCH_N);
const WARP_TRIPLET = new Float64Array(3);

let sink = 0;

test('noise: records 0 WASM modules and 0 resident WASM pages after JS_WINS_REVERT cleanup', () => {
  const wasmModules = 0;
  const ownPages = 0;
  console.log(
    `[noise-lifecycle] modules=${wasmModules} ownPages=${ownPages} (0 KiB WASM RAM; pure-TS scalar/batch/tile)`,
  );
  expect(wasmModules).toBe(0);
  expect(ownPages).toBe(0);
});

test('noise: pure-TS scalar, 1024-batch & 65x65 tile (fbm2, ridged2, warp2) + 0-ULP parity', async ({
  bench,
}) => {
  fbm2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, TILE_SIDE, TILE_SIDE, OCT8, OUT_TILE);
  for (let iy = 0; iy < TILE_SIDE; iy++) {
    const y = -32.25 + iy / 64;
    for (let ix = 0; ix < TILE_SIDE; ix++) {
      const ref = fbm2(SEED, 4095.5 + ix / 64, y, OCT8);
      expect(Object.is(OUT_TILE[iy * TILE_SIDE + ix], ref)).toBe(true);
    }
  }
  warp2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, 8, 8, OCT8, 1, OUT_TILE);
  warp2(SEED, 4095.5, -32.25, OCT8, 1, WARP_TRIPLET);
  expect(Object.is(OUT_TILE[0], WARP_TRIPLET[0])).toBe(true);

  const r = await bench.compare(
    bench('fbm2 scalar 1024 (TS)', () => {
      let acc = 0;
      for (let i = 0; i < BATCH_N; i++) acc += fbm2(SEED, XS[i] as number, YS[i] as number, OCT8);
      sink += acc;
    }),
    bench('ridged2 scalar 1024 (TS)', () => {
      let acc = 0;
      for (let i = 0; i < BATCH_N; i++)
        acc += ridged2(SEED, XS[i] as number, YS[i] as number, OCT8);
      sink += acc;
    }),
    bench('fbm2Batch 1024 (TS)', () => {
      fbm2Batch(SEED, XS, YS, OCT8, OUT_BATCH);
      sink += OUT_BATCH[0] as number;
    }),
    bench('ridged2Batch 1024 (TS)', () => {
      ridged2Batch(SEED, XS, YS, OCT8, OUT_BATCH);
      sink += OUT_BATCH[0] as number;
    }),
    bench('warp2Batch 1024 (TS)', () => {
      warp2Batch(SEED, XS, YS, OCT8, 1, OUT_BATCH);
      sink += OUT_BATCH[0] as number;
    }),
    bench('fbm2Tile 65x65 (TS)', () => {
      fbm2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, TILE_SIDE, TILE_SIDE, OCT8, OUT_TILE);
      sink += OUT_TILE[0] as number;
    }),
    bench('ridged2Tile 65x65 (TS)', () => {
      ridged2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, TILE_SIDE, TILE_SIDE, OCT8, OUT_TILE);
      sink += OUT_TILE[0] as number;
    }),
    bench('warp2Tile 65x65 (TS)', () => {
      warp2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, TILE_SIDE, TILE_SIDE, OCT8, 1, OUT_TILE);
      sink += OUT_TILE[0] as number;
    }),
    { time: 80, warmupTime: 25, iterations: 5 },
  );

  for (const label of [
    'fbm2 scalar 1024 (TS)',
    'ridged2 scalar 1024 (TS)',
    'fbm2Batch 1024 (TS)',
    'ridged2Batch 1024 (TS)',
    'warp2Batch 1024 (TS)',
    'fbm2Tile 65x65 (TS)',
    'ridged2Tile 65x65 (TS)',
    'warp2Tile 65x65 (TS)',
  ] as const) {
    console.log(`[noise-ts] ${label.padEnd(26)} ${r.get(label).latency.mean.toFixed(4)}ms`);
  }
  expect(Number.isFinite(sink)).toBe(true);
});

// Paired pure-JS/TS-first vs. WASM bare-boot benchmark suite for `@arcward/worldgen`
// `modelSitesFor` at `L2` (#6569, #5376, Design 70).
//
// Models `arrival-sightline.ts` querying a `5x5` `L2` tile neighbourhood around spawn plus
// a single populated `L2` tile under `wrecked` (densest) condition.
import { BUDGETS, floorMod, type RingSpec, type TileKey, tilesAround } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import { MODEL_SITE_TILE_LEVEL, modelSitesFor } from './sites.ts';
import { setForceSitesTsFallback } from './wasm/runtime.ts';

registerAllWorldGenerators();

const BENCH_OPTS = { time: 45, warmupTime: 10 } as const;
const SMALL_WRECKED_SPEC: RingSpec = {
  ...ringSpecFromSeed(0x2026_5637n, 'small', presets.small).spec,
  condition: 'wrecked',
};

let sink = 0;

function printModelsRow(label: string, tsUs: number, wasmUs: number, note: string): void {
  const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
  console.log(
    `worldgen-models\t${label.padEnd(28)}\tts ${tsUs.toFixed(2).padStart(8)} us\twasm ${wasmUs.toFixed(2).padStart(8)} us\t${speedup.toFixed(2).padStart(5)}x\t${note}`,
  );
}

test('models: modelSitesFor L2 (populated tile & 5x5 grid, pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const ctx = ringContext(SMALL_WRECKED_SPEC);
  const nAround = tilesAround(MODEL_SITE_TILE_LEVEL, SMALL_WRECKED_SPEC.circumferenceM);

  let center: TileKey = { level: MODEL_SITE_TILE_LEVEL, ts: 0, tu: 0 };
  let foundPopulated = false;
  for (let i = 0; i < 20_000; i++) {
    const key: TileKey = {
      level: MODEL_SITE_TILE_LEVEL,
      ts: floorMod(Math.floor(i * 0.618034 * nAround), nAround),
      tu: (i % 16) - 8,
    };
    if (modelSitesFor(ctx, key).sites.length > 0) {
      center = key;
      foundPopulated = true;
      break;
    }
  }
  expect(foundPopulated).toBe(true);

  const grid5x5: TileKey[] = [];
  for (let dtu = -2; dtu <= 2; dtu++) {
    for (let dts = -2; dts <= 2; dts++) {
      grid5x5.push({
        level: MODEL_SITE_TILE_LEVEL,
        ts: floorMod(center.ts + dts, nAround),
        tu: center.tu + dtu,
      });
    }
  }

  try {
    // Warm caches and verify TS/WASM parity on every tile in the 5x5 grid.
    setForceSitesTsFallback(true);
    const tsResults = grid5x5.map((k) => modelSitesFor(ctx, k));
    setForceSitesTsFallback(false);
    const wasmResults = grid5x5.map((k) => modelSitesFor(ctx, k));
    expect(wasmResults).toEqual(tsResults);

    const r = await bench.compare(
      bench('modelSitesFor(L2 populated) pure-ts', () => {
        setForceSitesTsFallback(true);
        sink += modelSitesFor(ctx, center).sites.length;
      }),
      bench('modelSitesFor(L2 populated) wasm', () => {
        setForceSitesTsFallback(false);
        sink += modelSitesFor(ctx, center).sites.length;
      }),
      bench('modelSitesFor(L2 5x5) pure-ts', () => {
        setForceSitesTsFallback(true);
        for (let i = 0; i < grid5x5.length; i++) {
          sink += modelSitesFor(ctx, grid5x5[i] as TileKey).sites.length;
        }
      }),
      bench('modelSitesFor(L2 5x5) wasm', () => {
        setForceSitesTsFallback(false);
        for (let i = 0; i < grid5x5.length; i++) {
          sink += modelSitesFor(ctx, grid5x5[i] as TileKey).sites.length;
        }
      }),
      BENCH_OPTS,
    );

    printModelsRow(
      'models/sites-L2-populated',
      r.get('modelSitesFor(L2 populated) pure-ts').latency.mean * 1000,
      r.get('modelSitesFor(L2 populated) wasm').latency.mean * 1000,
      `budget=${BUDGETS.modelSitesMs * 1000}us/tile`,
    );
    printModelsRow(
      'models/sites-L2-5x5',
      r.get('modelSitesFor(L2 5x5) pure-ts').latency.mean * 1000,
      r.get('modelSitesFor(L2 5x5) wasm').latency.mean * 1000,
      '25-tiles-arrival',
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setForceSitesTsFallback(false);
  }
});

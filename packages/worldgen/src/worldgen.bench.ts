// Multi-point batch vs. scalar terrain benchmark suite (`#6878`, Refs `#5376`).
// Measures 111-point (`37x3` horizon) and 289-point (`17x17` local-grid) batches across
// `evalBaseHeightsInto` (WASM), `evalBaseHeightsIntoTs` (hoisted pure-TS), and scalar loops.
import { floorMod, tilesAround } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from './context/ring-context.ts';
import {
  evalBaseHeightNormalised,
  evalBaseHeightNormalisedTs,
  evalBaseHeightsInto,
  evalBaseHeightsIntoTs,
} from './terrain/layers.ts';
import { setForceTerrainScalarTsFallback } from './terrain/wasm/scalar-runtime.ts';

const BENCH_OPTS = { time: 60, warmupTime: 15 } as const;
const GREAT_SPEC = ringSpecFromSeed(0x2026_6878n, 'great', presets.great).spec;
let sink = 0;

function makeGridBatch(
  count: number,
  tiles0: number,
  halfW: number,
): {
  readonly ts0s: Float64Array;
  readonly ss: Float64Array;
  readonly us: Float64Array;
  readonly out: Float64Array;
} {
  const ts0s = new Float64Array(count);
  const ss = new Float64Array(count);
  const us = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    ts0s[i] = floorMod(100 + Math.floor((i * 19) / 64), tiles0);
    ss[i] = (i * 19) % 64;
    us[i] = ((i % 17) - 8) * (halfW * 0.05);
  }
  return { ts0s, ss, us, out: new Float64Array(count) };
}

test('batch terrain: evalBaseHeightsInto WASM vs evalBaseHeightsIntoTs vs scalar loops (#6878)', async ({
  bench,
}) => {
  const ctx = ringContext({ ...GREAT_SPEC, condition: 'wrecked' });
  const tiles0 = tilesAround(0, GREAT_SPEC.circumferenceM);
  const b111 = makeGridBatch(111, tiles0, ctx.halfWidthM);
  const b289 = makeGridBatch(289, tiles0, ctx.halfWidthM);

  try {
    const r = await bench.compare(
      bench('111pt scalar-loop pure-ts', () => {
        for (let i = 0; i < 111; i++) {
          b111.out[i] = evalBaseHeightNormalisedTs(
            ctx,
            b111.ts0s[i] as number,
            b111.ss[i] as number,
            b111.us[i] as number,
            TERRAIN_OCTAVES,
          );
        }
        sink += b111.out[0] as number;
      }),
      bench('111pt evalBaseHeightsIntoTs', () => {
        evalBaseHeightsIntoTs(ctx, b111.ts0s, b111.ss, b111.us, 111, TERRAIN_OCTAVES, b111.out);
        sink += b111.out[0] as number;
      }),
      bench('111pt scalar-loop wasm', () => {
        setForceTerrainScalarTsFallback(false);
        for (let i = 0; i < 111; i++) {
          b111.out[i] = evalBaseHeightNormalised(
            ctx,
            b111.ts0s[i] as number,
            b111.ss[i] as number,
            b111.us[i] as number,
            TERRAIN_OCTAVES,
          );
        }
        sink += b111.out[0] as number;
      }),
      bench('111pt evalBaseHeightsInto wasm', () => {
        setForceTerrainScalarTsFallback(false);
        evalBaseHeightsInto(ctx, b111.ts0s, b111.ss, b111.us, 111, TERRAIN_OCTAVES, b111.out);
        sink += b111.out[0] as number;
      }),
      bench('289pt scalar-loop pure-ts', () => {
        for (let i = 0; i < 289; i++) {
          b289.out[i] = evalBaseHeightNormalisedTs(
            ctx,
            b289.ts0s[i] as number,
            b289.ss[i] as number,
            b289.us[i] as number,
            TERRAIN_OCTAVES,
          );
        }
        sink += b289.out[0] as number;
      }),
      bench('289pt evalBaseHeightsIntoTs', () => {
        evalBaseHeightsIntoTs(ctx, b289.ts0s, b289.ss, b289.us, 289, TERRAIN_OCTAVES, b289.out);
        sink += b289.out[0] as number;
      }),
      bench('289pt scalar-loop wasm', () => {
        setForceTerrainScalarTsFallback(false);
        for (let i = 0; i < 289; i++) {
          b289.out[i] = evalBaseHeightNormalised(
            ctx,
            b289.ts0s[i] as number,
            b289.ss[i] as number,
            b289.us[i] as number,
            TERRAIN_OCTAVES,
          );
        }
        sink += b289.out[0] as number;
      }),
      bench('289pt evalBaseHeightsInto wasm', () => {
        setForceTerrainScalarTsFallback(false);
        evalBaseHeightsInto(ctx, b289.ts0s, b289.ss, b289.us, 289, TERRAIN_OCTAVES, b289.out);
        sink += b289.out[0] as number;
      }),
      BENCH_OPTS,
    );

    for (const [label, tsScalar, tsBatch, wScalar, wBatch] of [
      [
        '111pt (37x3 horizon)',
        r.get('111pt scalar-loop pure-ts').latency.mean * 1000,
        r.get('111pt evalBaseHeightsIntoTs').latency.mean * 1000,
        r.get('111pt scalar-loop wasm').latency.mean * 1000,
        r.get('111pt evalBaseHeightsInto wasm').latency.mean * 1000,
      ],
      [
        '289pt (17x17 local-grid)',
        r.get('289pt scalar-loop pure-ts').latency.mean * 1000,
        r.get('289pt evalBaseHeightsIntoTs').latency.mean * 1000,
        r.get('289pt scalar-loop wasm').latency.mean * 1000,
        r.get('289pt evalBaseHeightsInto wasm').latency.mean * 1000,
      ],
    ] as const) {
      console.log(
        `worldgen-batch\t${label}\tts-scalar ${tsScalar.toFixed(1)} us\tts-batch ${tsBatch.toFixed(1)} us (${(tsScalar / tsBatch).toFixed(2)}x)\twasm-scalar ${wScalar.toFixed(1)} us\twasm-batch ${wBatch.toFixed(1)} us (${(wScalar / wBatch).toFixed(2)}x vs scalar, ${(tsScalar / wBatch).toFixed(2)}x vs ts-scalar)`,
      );
    }
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setForceTerrainScalarTsFallback(false);
  }
});

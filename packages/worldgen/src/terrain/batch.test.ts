// 0-ULP bit-exact parity for `heightsBatchInto` & `groundAndWaterBatchInto` across
// ring-v1, ring-v2, custom generators, water carving, wrap seams, non-finite inputs,
// and WASM / pure-TS fallback modes (#6935).
import { floorMod, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { groundAndWaterBatchInto, heightsBatchInto } from '../index.ts';
import { groundAndWaterAt, heightAt } from './layers.ts';
import { setForceTerrainScalarTsFallback } from './wasm/scalar-runtime.ts';

function assertBitExact(actual: number, expected: number, label: string): void {
  if (!Object.is(actual, expected)) {
    const buf = new ArrayBuffer(16);
    const f = new Float64Array(buf);
    const u = new BigUint64Array(buf);
    f[0] = actual;
    f[1] = expected;
    throw new Error(
      `${label}: mismatch actual=${actual} (0x${(u[0] ?? 0n).toString(16)}) vs expected=${expected} (0x${(u[1] ?? 0n).toString(16)})`,
    );
  }
}

function buildCoords(
  ctx: ReturnType<typeof ringContext>,
  n: number,
  seedOffset = 0,
): { ts0s: Float64Array; ss: Float64Array; us: Float64Array } {
  const ts0s = new Float64Array(n);
  const ss = new Float64Array(n);
  const us = new Float64Array(n);
  const c0 = tilesAround(0, ctx.spec.circumferenceM);
  for (let i = 0; i < n; i++) {
    const k = i + seedOffset;
    if (i === 0) {
      ts0s[i] = c0 - 1;
      ss[i] = 63.999999;
      us[i] = 0;
    } else if (i === 1) {
      ts0s[i] = 0;
      ss[i] = -4;
      us[i] = ctx.halfWidthM * 0.25;
    } else if (i === 2) {
      ts0s[i] = -1;
      ss[i] = 130.25;
      us[i] = -0;
    } else if (i === 3) {
      ts0s[i] = c0;
      ss[i] = -0;
      us[i] = ctx.halfWidthM * 0.96;
    } else {
      ts0s[i] = floorMod(k * 73 + 5, c0);
      ss[i] = ((k * 13.375) % 64) - 2;
      us[i] = ((k % 23) - 11) * (ctx.halfWidthM * 0.085);
    }
  }
  return { ts0s, ss, us };
}

describe('terrain batch carved queries (`heightsBatchInto` / `groundAndWaterBatchInto`)', () => {
  it('matches scalar heightAt & groundAndWaterAt 0-ULP across ring-v1, ring-v2, custom generators, rivers, and chunk boundaries', () => {
    const greatSpec = ringSpecFromName('batch-carve-great', presets.great).spec;
    const v1Ctx = ringContext({ ...greatSpec, condition: 'wrecked' });
    const v2Ctx = ringContext({ ...greatSpec, terrainVersion: 2 });
    const orbitalCtx = ringContext(ringSpecFromName('batch-carve-orb', presets.orbital).spec);
    const cylinderCtx = ringContext(
      ringSpecFromName('batch-carve-cyl', presets['island-three-banded']).spec,
    );
    const topoCtx = ringContext(ringSpecFromName('batch-carve-topo', presets.topopolis).spec);

    const contexts = [
      ['v1-great', v1Ctx],
      ['v1-orbital', orbitalCtx],
      ['v2-great', v2Ctx],
      ['custom-cylinder', cylinderCtx],
      ['custom-topopolis', topoCtx],
    ] as const;

    const scalarInfo = { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };

    for (const [label, ctx] of contexts) {
      const sizes =
        label === 'v1-great' || label === 'v2-great'
          ? ([0, 1, 17, 111, 289, 1025] as const)
          : ([17, 111, 289] as const);
      for (const n of sizes) {
        const { ts0s, ss, us } = buildCoords(ctx, n);
        if (label === 'v1-great' && n >= 10) {
          // Probe known inland river valley tile on v1 (`ts0 = 176_103, u = 1_250`).
          ts0s[4] = 176_103;
          ss[4] = 32;
          us[4] = 1_250;
          ts0s[5] = 176_103;
          ss[5] = 36;
          us[5] = 1_258;
        }
        const hBatch = heightsBatchInto(ctx, ts0s, ss, us, n, new Float64Array(n));
        const gwH = new Float64Array(n);
        const gwKind = new Uint8Array(n);
        const gwSurf = new Float64Array(n);
        const gwFlowS = new Float64Array(n);
        const gwFlowU = new Float64Array(n);
        groundAndWaterBatchInto(ctx, ts0s, ss, us, n, gwH, gwKind, gwSurf, gwFlowS, gwFlowU);

        // Also test partial water outputs (collector local-grid pattern) into JS arrays.
        const hArr = new Array<number>(n);
        const kindArr = new Array<number>(n);
        const surfArr = new Array<number>(n);
        groundAndWaterBatchInto(ctx, ts0s, ss, us, n, hArr, kindArr, surfArr);

        for (let i = 0; i < n; i++) {
          const ts0 = ts0s[i] as number;
          const s = ss[i] as number;
          const u = us[i] as number;
          const expH = heightAt(ctx, ts0, s, u);
          assertBitExact(hBatch[i] as number, expH, `${label}[${n}] height@${i}`);

          const expGwH = groundAndWaterAt(ctx, ts0, s, u, scalarInfo);
          assertBitExact(gwH[i] as number, expGwH, `${label}[${n}] gwH@${i}`);
          assertBitExact(gwKind[i] as number, scalarInfo.kind, `${label}[${n}] gwKind@${i}`);
          assertBitExact(gwSurf[i] as number, scalarInfo.surfaceM, `${label}[${n}] gwSurf@${i}`);
          assertBitExact(gwFlowS[i] as number, scalarInfo.flowS, `${label}[${n}] gwFlowS@${i}`);
          assertBitExact(gwFlowU[i] as number, scalarInfo.flowU, `${label}[${n}] gwFlowU@${i}`);

          assertBitExact(hArr[i] as number, expGwH, `${label}[${n}] hArr@${i}`);
          assertBitExact(kindArr[i] as number, scalarInfo.kind, `${label}[${n}] kindArr@${i}`);
          assertBitExact(surfArr[i] as number, scalarInfo.surfaceM, `${label}[${n}] surfArr@${i}`);
        }
      }
    }
  });

  it('matches scalar 0-ULP for non-finite / out-of-range coordinates, TS fallback toggle, and invalid RingContext', () => {
    const spec = ringSpecFromName('batch-carve-nf', presets.great).spec;
    const ctx = ringContext(spec);
    const { ts0s, ss, us } = buildCoords(ctx, 1050);
    ts0s[5] = Number.NaN;
    ss[17] = Number.POSITIVE_INFINITY;
    us[31] = Number.NEGATIVE_INFINITY;
    us[1040] = 1e10;
    ts0s[1045] = Number.NaN;
    ss[1045] = -0;

    const scalarInfo = { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };
    const wasmH = heightsBatchInto(ctx, ts0s, ss, us, 1050, new Float64Array(1050));
    const wasmGwH = new Float64Array(1050);
    const wasmKind = new Int32Array(1050);
    const wasmSurf = new Float64Array(1050);
    const wasmFlowS = new Float64Array(1050);
    const wasmFlowU = new Float64Array(1050);
    groundAndWaterBatchInto(
      ctx,
      ts0s,
      ss,
      us,
      1050,
      wasmGwH,
      wasmKind,
      wasmSurf,
      wasmFlowS,
      wasmFlowU,
    );

    for (let i = 0; i < 1050; i++) {
      const ts0 = ts0s[i] as number;
      const s = ss[i] as number;
      const u = us[i] as number;
      assertBitExact(wasmH[i] as number, heightAt(ctx, ts0, s, u), `nf-height@${i}`);
      assertBitExact(
        wasmGwH[i] as number,
        groundAndWaterAt(ctx, ts0, s, u, scalarInfo),
        `nf-gwH@${i}`,
      );
      assertBitExact(wasmKind[i] as number, scalarInfo.kind, `nf-kind@${i}`);
      assertBitExact(wasmSurf[i] as number, scalarInfo.surfaceM, `nf-surf@${i}`);
      assertBitExact(wasmFlowS[i] as number, scalarInfo.flowS, `nf-flowS@${i}`);
      assertBitExact(wasmFlowU[i] as number, scalarInfo.flowU, `nf-flowU@${i}`);
    }

    setForceTerrainScalarTsFallback(true);
    try {
      const tsH = heightsBatchInto(ctx, ts0s, ss, us, 289, new Float64Array(289));
      for (let i = 0; i < 289; i++) {
        assertBitExact(tsH[i] as number, wasmH[i] as number, `ts-fallback-height@${i}`);
      }
    } finally {
      setForceTerrainScalarTsFallback(false);
    }

    expect(() =>
      heightsBatchInto(
        { ...ctx, tilesAround0: Number.POSITIVE_INFINITY },
        ts0s,
        ss,
        us,
        0,
        new Float64Array(0),
      ),
    ).toThrow(RangeError);
    expect(() =>
      groundAndWaterBatchInto(null as unknown as typeof ctx, ts0s, ss, us, 1, new Float64Array(1)),
    ).toThrow(RangeError);
  });
});

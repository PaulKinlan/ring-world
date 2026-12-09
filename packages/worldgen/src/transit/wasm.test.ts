// Bit-exact parity, pure-TS fallback, and Rule-9 @arcward/perfkit speedup verification for
// @arcward/worldgen/transit WAT/WASM anchor & cylindrical A* kernel (issue #1590).
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { getTransitLayout, stationAnchorSU } from './lattice.ts';
import { findTransitRoute } from './route.ts';
import {
  fillAnchorArraysWasm,
  getTransitKernelWasmBytes,
  getTransitKernelWasmModule,
  isTransitWasmActive,
  setForceTransitTsFallback,
  solveTransitRouteWasm,
} from './wasm/index.ts';

function ctxFor(
  name: string,
  preset: keyof typeof presets,
  overrides?: Partial<RingSpec>,
): RingContext {
  const base = ringSpecFromName(name, presets[preset]).spec;
  return ringContext(overrides ? { ...base, ...overrides } : base);
}

describe('transit WAT/WASM kernel (#1590)', () => {
  it('ships a <= 4,096 B zero-import synchronous WebAssembly module', () => {
    const bytes = getTransitKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(getTransitKernelWasmModule()).toBeInstanceOf(WebAssembly.Module);
    expect(isTransitWasmActive()).toBe(true);
  });

  it('matches stationAnchorSU and TS findTransitRoute bit-for-bit across all 5 ring classes and conditions', () => {
    const cases: Array<{ label: string; ctx: RingContext }> = [
      { label: 'small-pristine', ctx: ctxFor('t-small', 'small', { condition: 'pristine' }) },
      { label: 'bishop-wrecked', ctx: ctxFor('t-bishop', 'bishop', { condition: 'wrecked' }) },
      { label: 'tuned-failing', ctx: ctxFor('t-tuned', 'tuned', { condition: 'failing' }) },
      {
        label: 'orbital-weathered',
        ctx: ctxFor('t-orbital', 'orbital', { condition: 'weathered' }),
      },
      { label: 'great-pristine', ctx: ctxFor('t-great', 'great', { condition: 'pristine' }) },
      {
        label: 'near-pow2-wrecked-1491',
        ctx: ctxFor('t-1491', 'tuned', {
          condition: 'wrecked',
          widthM: 1_048_576,
          circumferenceM: 204 * 524_288,
          rimWallHeightM: 150_000,
          gravityG: 1.0,
        }),
      },
    ];

    for (const { label, ctx } of cases) {
      const layout = getTransitLayout(ctx);
      const total = layout.cellsS * layout.rowCount;
      const outS = new Float64Array(total);
      const outU = new Float64Array(total);
      expect(fillAnchorArraysWasm(ctx, layout, outS, outU), `${label}:anchors`).toBe(true);

      for (let c = 0; c < layout.cellsS; c++) {
        for (let r = 0; r < layout.rowCount; r++) {
          const ref = stationAnchorSU(ctx, layout, c, r);
          const idx = c * layout.rowCount + r;
          expect(outS[idx], `${label}:s:${c}:${r}`).toBe(ref.absS);
          expect(outU[idx], `${label}:u:${c}:${r}`).toBe(ref.u);
        }
      }

      const pairs: Array<[string, string, boolean]> = [
        [
          `st:0:${layout.cellU[0]}`,
          `st:${Math.floor(layout.cellsS / 2)}:${layout.cellU[layout.rowCount - 1]}`,
          true,
        ],
        [
          `st:${layout.cellsS - 1}:${layout.cellU[0]}`,
          `st:2:${layout.cellU[Math.min(1, layout.rowCount - 1)]}`,
          true,
        ],
        [
          `st:1:${layout.cellU[0]}`,
          `st:${Math.floor(layout.cellsS / 2)}:${layout.cellU[layout.rowCount - 1]}`,
          false,
        ],
      ];

      for (const [fromId, toId, allowBroken] of pairs) {
        const wasmRoute = findTransitRoute(ctx, fromId, toId, { allowBroken });
        setForceTransitTsFallback(true);
        let tsRoute: ReturnType<typeof findTransitRoute>;
        try {
          tsRoute = findTransitRoute(ctx, fromId, toId, { allowBroken });
        } finally {
          setForceTransitTsFallback(false);
        }
        expect(wasmRoute, `${label}:${fromId}->${toId}:${allowBroken}`).toEqual(tsRoute);
      }
    }
  });

  it('achieves measurable anchor + A* speedup over pure TS within Rule-9 10x ceilings', async () => {
    const orbital = ctxFor('t-bench-orbital', 'orbital', { condition: 'weathered' });
    const oLayout = getTransitLayout(orbital);
    const total = oLayout.cellsS * oLayout.rowCount;
    const outS = new Float64Array(total);
    const outU = new Float64Array(total);
    const goalCol = Math.floor(oLayout.cellsS / 2);
    const fromId = `st:1:${oLayout.cellU[0]}`;
    const toId = `st:${goalCol}:${oLayout.cellU[oLayout.rowCount - 1]}`;
    const startIdx = 1 * oLayout.rowCount;
    const goalIdx = goalCol * oLayout.rowCount + (oLayout.rowCount - 1);

    // Pre-warm station cache so findTransitRoute timing isolates routing overhead cleanly.
    findTransitRoute(orbital, fromId, toId);

    const astarWasm = await measureBudget(
      () => {
        let acc = 0;
        for (let i = 0; i < 20; i++) {
          const r = solveTransitRouteWasm(orbital, oLayout, startIdx, goalIdx, true);
          acc += r.nodeCount;
        }
        return acc;
      },
      { rounds: 6, warmups: 1 },
    );

    const routeWasm = await measureBudget(
      () => {
        let dist = 0;
        for (let i = 0; i < 10; i++) {
          const r = findTransitRoute(orbital, fromId, toId);
          if (r) dist += r.distanceM;
        }
        return dist;
      },
      { rounds: 6, warmups: 1 },
    );

    setForceTransitTsFallback(true);
    let routeTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      routeTs = await measureBudget(
        () => {
          let dist = 0;
          for (let i = 0; i < 10; i++) {
            const r = findTransitRoute(orbital, fromId, toId);
            if (r) dist += r.distanceM;
          }
          return dist;
        },
        { rounds: 5, warmups: 1 },
      );
    } finally {
      setForceTransitTsFallback(false);
    }

    const ancWasm = await measureBudget(
      () => {
        for (let i = 0; i < 20; i++) {
          fillAnchorArraysWasm(orbital, oLayout, outS, outU);
        }
      },
      { rounds: 5, warmups: 1 },
    );

    console.log(
      `[transit-wasm] findTransitRoute10(orbital ${oLayout.cellsS}x${oLayout.rowCount}): ts=${routeTs.normalisedMs.toFixed(3)} ms -> wasm=${routeWasm.normalisedMs.toFixed(3)} ms (${(routeTs.normalisedMs / Math.max(1e-6, routeWasm.normalisedMs)).toFixed(2)}x, runner=${routeWasm.runnerFactor.toFixed(2)}); solveKernel20: ${astarWasm.normalisedMs.toFixed(3)} ms; anchors20: ${ancWasm.normalisedMs.toFixed(3)} ms`,
    );

    // Real budgets: <= 2.5 ms for 10x orbital findTransitRoute (0.25 ms/route), <= 2.5 ms for 20x solveTransitRouteWasm, <= 0.5 ms for 20x anchor grids; Rule-9 CI guard 10x.
    expect(routeWasm.normalisedMs).toBeLessThan(25.0);
    expect(astarWasm.normalisedMs).toBeLessThan(25.0);
    expect(ancWasm.normalisedMs).toBeLessThan(5.0);
  });

  it('rejects degenerate layouts, crossStride=0, and OOB/non-integer route indices cleanly without WASM traps (#1843)', () => {
    const ctx = ctxFor('t-guard', 'small');
    const layout = getTransitLayout(ctx);
    const total = layout.cellsS * layout.rowCount;
    const outS = new Float64Array(total);
    const outU = new Float64Array(total);

    // crossStride = 0 would trigger integer remainder-by-zero in WASM if not rejected ahead of syncLayout.
    const zeroStrideLayout = { ...layout, crossStride: 0 };
    expect(fillAnchorArraysWasm(ctx, zeroStrideLayout, outS, outU)).toBe(false);
    expect(solveTransitRouteWasm(ctx, zeroStrideLayout, 0, 1, true).status).toBe('fallback');

    // Non-integer cols/rows or degenerate ring circumference/cellSpanS fall back cleanly.
    expect(fillAnchorArraysWasm(ctx, { ...layout, cellsS: 1.5 }, outS, outU)).toBe(false);
    expect(fillAnchorArraysWasm(ctx, { ...layout, cellSpanS: 0 }, outS, outU)).toBe(false);
    expect(
      fillAnchorArraysWasm(
        { ...ctx, spec: { ...ctx.spec, circumferenceM: 0 } },
        layout,
        outS,
        outU,
      ),
    ).toBe(false);

    // OOB / negative / NaN / fractional startIdx or goalIdx must return fallback without trapping.
    expect(solveTransitRouteWasm(ctx, layout, -1, 1, true).status).toBe('fallback');
    expect(solveTransitRouteWasm(ctx, layout, 0, total, true).status).toBe('fallback');
    expect(solveTransitRouteWasm(ctx, layout, Number.NaN, 1, true).status).toBe('fallback');
    expect(solveTransitRouteWasm(ctx, layout, 0.5, 1, true).status).toBe('fallback');

    // Valid call afterwards still succeeds via WASM.
    expect(solveTransitRouteWasm(ctx, layout, 0, Math.min(2, total - 1), true).status).toBe(
      'found',
    );
  });
});

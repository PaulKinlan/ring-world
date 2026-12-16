import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { createEcologyGrid } from '../../ecology/grid.ts';
import { generateTreeOfLife } from '../../life/tree-of-life/index.ts';
import { generateFaunaCatalog } from '../catalog.ts';
import { placeFaunaCell } from '../place.ts';
import { FAUNA_PLACE_KERNEL_WASM_B64 } from './bytes.ts';
import {
  acquireFaunaWasmRuntime,
  disposeFaunaWasmInstance,
  FAUNA_WASM_MAX_POINTS,
  fillFaunaWasmCenter,
  fillFaunaWasmSlopePair,
  fillFaunaWasmTriplet,
  getFaunaWasmModule,
  isFaunaWasmActive,
  runFaunaWasmBaseBatch,
  setFaunaWasmDisabled,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('fauna-place WAT/WASM kernel (#1412)', () => {
  it('stays <= 4,096 B, validates cleanly, and matches committed .wasm binary byte-for-byte', () => {
    const bin = Buffer.from(FAUNA_PLACE_KERNEL_WASM_B64, 'base64');
    expect(bin.byteLength).toBeGreaterThan(0);
    expect(bin.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bin)).toBe(true);
    const onDisk = readFileSync(join(wasmDir, 'fauna-place-kernel.wasm'));
    expect(Buffer.compare(bin, onDisk)).toBe(0);
    expect(isFaunaWasmActive()).toBe(true);
  });

  it('matches scalar TS fallback bit-for-bit across all 5 presets, seam wraps, and live EcologyGrid', () => {
    const presetKeys: Array<keyof typeof presets> = [
      'bishop',
      'small',
      'tuned',
      'orbital',
      'great',
    ];
    try {
      for (const pk of presetKeys) {
        const ctx = ringContext(ringSpecFromName(`fauna-wasm-${pk}`, presets[pk]).spec);
        const catalog = generateFaunaCatalog(ctx.spec);
        const tree = generateTreeOfLife(ctx.spec);
        const eco = createEcologyGrid(ctx, tree, { maxCells: 64, warmupSteps: 2 });
        const cells: ReadonlyArray<[number, number, number, boolean]> = [
          [0, 0, 0.25, false],
          [-1, 0, 0.5, false],
          [17, 1, 0.75, true],
          [52, -1, 0.1, false],
        ];
        for (const [cs, cu, phase, useEco] of cells) {
          setFaunaWasmDisabled(false);
          const wasmTile = placeFaunaCell(ctx, catalog, cs, cu, phase, useEco ? eco : undefined);

          setFaunaWasmDisabled(true);
          const tsTile = placeFaunaCell(ctx, catalog, cs, cu, phase, useEco ? eco : undefined);

          expect(wasmTile).toEqual(tsTile);
        }
      }
    } finally {
      setFaunaWasmDisabled(false);
    }
  });

  it('accelerates placeFaunaCell well inside budget (< 1.5 ms real / < 15 ms CI 10x cap) via measureBudget', async () => {
    const ctx = ringContext(ringSpecFromName('fauna-wasm-perf', presets.great).spec);
    const catalog = generateFaunaCatalog(ctx.spec);

    try {
      setFaunaWasmDisabled(false);
      for (let i = 0; i < 6; i++) placeFaunaCell(ctx, catalog, 50 + i, 0, 0.25);
      const wasmM = await measureBudget(
        () => {
          placeFaunaCell(ctx, catalog, 52, 0, 0.25);
        },
        { warmups: 2, rounds: 10, pauseMs: 5 },
      );

      setFaunaWasmDisabled(true);
      for (let i = 0; i < 4; i++) placeFaunaCell(ctx, catalog, 50 + i, 0, 0.25);
      const tsM = await measureBudget(
        () => {
          placeFaunaCell(ctx, catalog, 52, 0, 0.25);
        },
        { warmups: 2, rounds: 6, pauseMs: 5 },
      );

      const speedup = tsM.ms / Math.max(1e-6, wasmM.ms);
      // Real budget 1.5 ms; CI 10x cap 15.0 ms.
      console.log(
        `[fauna-wasm] placeFaunaCell WASM=${wasmM.ms.toFixed(4)} ms (norm ${wasmM.normalisedMs.toFixed(4)} ms, factor ${wasmM.runnerFactor.toFixed(2)}) vs TS=${tsM.ms.toFixed(4)} ms (${speedup.toFixed(2)}x faster)`,
      );
      expect(wasmM.normalisedMs).toBeLessThan(15.0);
    } finally {
      setFaunaWasmDisabled(false);
    }
  });

  it('prevents cross-context ringKey/empty-key aliasing, validates bounds, and handles extreme coords & Wasm traps (#1872)', () => {
    const specA = ringSpecFromName('fauna-alias-a', presets.small).spec;
    const specB = ringSpecFromName('fauna-alias-b', presets.small).spec;
    const ctxA = ringContext(specA);
    const ctxB = ringContext(specB);
    const catA = generateFaunaCatalog(specA);
    const catB = generateFaunaCatalog(specB);

    // Clone ctxB with identical ringKey to ctxA, plus an empty-string ringKey clone.
    const ctxBSharedKey = { ...ctxB, ringKey: ctxA.ringKey };
    const ctxAEmptyKey = { ...ctxA, ringKey: '' as typeof ctxA.ringKey };

    try {
      setFaunaWasmDisabled(false);
      const wasmA = placeFaunaCell(ctxA, catA, 3, 0, 0.25);
      const wasmBShared = placeFaunaCell(ctxBSharedKey, catB, 3, 0, 0.25);
      const wasmAEmpty = placeFaunaCell(ctxAEmptyKey, catA, 3, 0, 0.25);

      setFaunaWasmDisabled(true);
      const tsA = placeFaunaCell(ctxA, catA, 3, 0, 0.25);
      const tsBShared = placeFaunaCell(ctxBSharedKey, catB, 3, 0, 0.25);
      const tsAEmpty = placeFaunaCell(ctxAEmptyKey, catA, 3, 0, 0.25);

      expect(wasmA).toEqual(tsA);
      expect(wasmBShared).toEqual(tsBShared);
      expect(wasmAEmpty).toEqual(tsAEmpty);
    } finally {
      setFaunaWasmDisabled(false);
    }

    // Invalid context parameters return null from acquireFaunaWasmRuntime without poisoning cache.
    expect(acquireFaunaWasmRuntime({ ...ctxA, provinceCdf: new Float64Array(0) })).toBeNull();
    expect(acquireFaunaWasmRuntime({ ...ctxA, builderPeriodS: 0 })).toBeNull();
    expect(acquireFaunaWasmRuntime({ ...ctxA, builderPeriodS: 0x2000_0000 })).toBeNull();
    expect(acquireFaunaWasmRuntime({ ...ctxA, localPeriodS: -4 })).toBeNull();
    expect(acquireFaunaWasmRuntime({ ...ctxA, tilesAround0: 0 })).toBeNull();
    expect(acquireFaunaWasmRuntime({ ...ctxA, halfWidthM: Number.NaN })).toBeNull();

    // Mid-loop missing style aborts cleanly and next valid context still succeeds.
    const badStyles = [...ctxA.provinceStyles];
    badStyles[badStyles.length - 1] = undefined as unknown as (typeof badStyles)[number];
    expect(acquireFaunaWasmRuntime({ ...ctxA, provinceStyles: badStyles })).toBeNull();

    const rt = acquireFaunaWasmRuntime(ctxA);
    expect(rt).not.toBeNull();
    if (rt !== null) {
      const normTs0 = new Float64Array(FAUNA_WASM_MAX_POINTS);
      const normS = new Float64Array(FAUNA_WASM_MAX_POINTS);

      // OOB basePtIdx / short output arrays throw RangeError.
      expect(() => fillFaunaWasmTriplet(rt, -1, ctxA, 0, 0, 0, 2, normTs0, normS)).toThrow(
        RangeError,
      );
      expect(() =>
        fillFaunaWasmTriplet(rt, FAUNA_WASM_MAX_POINTS - 2, ctxA, 0, 0, 0, 2, normTs0, normS),
      ).toThrow(RangeError);
      expect(() =>
        fillFaunaWasmTriplet(rt, 0, ctxA, 0, 0, 0, 2, new Float64Array(2), normS),
      ).toThrow(RangeError);
      expect(() => fillFaunaWasmCenter(rt, -1, ctxA, 0, 0, 0, normTs0, normS)).toThrow(RangeError);
      expect(() =>
        fillFaunaWasmCenter(rt, FAUNA_WASM_MAX_POINTS, ctxA, 0, 0, 0, normTs0, normS),
      ).toThrow(RangeError);
      expect(() => fillFaunaWasmSlopePair(rt, -1, 0, ctxA, 0, 0, 0, 2, normTs0, normS)).toThrow(
        RangeError,
      );
      expect(() =>
        fillFaunaWasmSlopePair(rt, 0, FAUNA_WASM_MAX_POINTS - 1, ctxA, 0, 0, 0, 2, normTs0, normS),
      ).toThrow(RangeError);

      // Extreme finite coordinates wrap without producing NaN/Infinity.
      fillFaunaWasmTriplet(rt, 0, ctxA, 1e308, 1e308, 0, 2, normTs0, normS);
      for (let i = 0; i < 3; i++) {
        expect(Number.isFinite(normTs0[i])).toBe(true);
        expect(Number.isFinite(normS[i])).toBe(true);
        expect(Number.isFinite(rt.ptSNorm[i])).toBe(true);
        expect(Number.isFinite(rt.ptXB[i])).toBe(true);
        expect(Number.isFinite(rt.ptXL[i])).toBe(true);
      }

      // runFaunaWasmBaseBatch guards nPts bounds and catches unexpected Wasm traps.
      expect(runFaunaWasmBaseBatch(rt, ctxA, 0)).toBe(true);
      expect(runFaunaWasmBaseBatch(rt, ctxA, -1)).toBe(false);
      expect(runFaunaWasmBaseBatch(rt, ctxA, FAUNA_WASM_MAX_POINTS + 1)).toBe(false);
      expect(runFaunaWasmBaseBatch(rt, ctxA, 1.5)).toBe(false);

      const trappingRt = {
        ...rt,
        exports: {
          ...rt.exports,
          evalFaunaBasePointsBatch() {
            throw new WebAssembly.RuntimeError('simulated trap');
          },
        },
      };
      expect(runFaunaWasmBaseBatch(trappingRt, ctxA, 3)).toBe(false);
    }
  });

  it('uses fixed-width SIMD (v128 > 0, relaxed == 0) and releases/re-instantiates idle instance', () => {
    const wat = readFileSync(join(wasmDir, 'fauna-place-kernel.wat'), 'utf8');
    const v128Ops = wat.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
    const relaxedOps = wat.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
    expect(v128Ops.length).toBeGreaterThan(0);
    expect(relaxedOps.length).toBe(0);

    const ctx = ringContext(ringSpecFromName('fauna-idle', presets.small).spec);
    const catalog = generateFaunaCatalog(ctx.spec);

    vi.useFakeTimers();
    try {
      disposeFaunaWasmInstance();
      const mod = getFaunaWasmModule();
      expect(mod).not.toBeNull();
      const OrigInstance = WebAssembly.Instance;
      let instCount = 0;
      const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
        m: WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) {
        if (m === mod) instCount++;
        return new OrigInstance(m, imports);
      } as unknown as typeof WebAssembly.Instance);
      try {
        const a = placeFaunaCell(ctx, catalog, 3, 0, 0.25);
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(500);
        const b = placeFaunaCell(ctx, catalog, 3, 0, 0.25);
        expect(instCount).toBe(1);
        expect(b).toEqual(a);
        vi.advanceTimersByTime(1000);
        const c = placeFaunaCell(ctx, catalog, 3, 0, 0.25);
        expect(instCount).toBe(2);
        expect(c).toEqual(a);
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
      disposeFaunaWasmInstance();
    }
  });
});

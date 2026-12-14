import { describe, expect, it } from 'vitest';
import {
  defineLogicBench,
  defineLogicVariant,
  LogicBenchParityError,
  runLogicBench,
  verifyLogicParity,
} from './index.ts';

describe('defineLogicBench & verifyLogicParity (#5853)', () => {
  it('validates spec invariants and defaults referenceVariantId and label cleanly', () => {
    const def = defineLogicBench({
      id: 'terrain-noise',
      domain: 'worldgen',
      parity: { mode: '0-ulp' },
      input: [1, 2, 3],
      variants: [{ id: 'ts', kind: 'ts', run: (arr) => arr.length }],
    });
    expect(def.label).toBe('terrain-noise');
    expect(def.referenceVariantId).toBe('ts');
    expect(Object.isFrozen(def)).toBe(true);

    expect(() =>
      defineLogicBench({
        id: '',
        domain: 'sim',
        parity: { mode: 'exact-int' },
        variants: [{ id: 'ts', kind: 'ts', run: () => 1 }],
      }),
    ).toThrow(TypeError);

    expect(() =>
      defineLogicBench({
        id: 'dup',
        domain: 'sim',
        parity: { mode: 'exact-int' },
        variants: [
          { id: 'ts', kind: 'ts', run: () => 1 },
          { id: 'ts', kind: 'algoV2', run: () => 1 },
        ],
      }),
    ).toThrow(/duplicate/i);

    expect(() =>
      defineLogicBench({
        id: 'bad-ref',
        domain: 'sim',
        referenceVariantId: 'missing',
        parity: { mode: 'exact-int' },
        variants: [{ id: 'ts', kind: 'ts', run: () => 1 }],
      }),
    ).toThrow(/referenceVariantId/i);

    expect(() =>
      defineLogicBench({
        id: 'bad-tol',
        domain: 'sim',
        parity: { mode: 'max-abs-diff', maxAbsDiff: -0.1 },
        variants: [{ id: 'ts', kind: 'ts', run: () => 1 }],
      }),
    ).toThrow(/maxAbsDiff/i);
  });

  it('verifies exact-int, 0-ulp, max-abs-diff, custom, TypedArrays, and nested records', () => {
    expect(
      verifyLogicParity(new Int32Array([1, 2, 3]), new Int32Array([1, 2, 3]), {
        mode: 'exact-int',
      }).ok,
    ).toBe(true);
    expect(verifyLogicParity(1.5, 1.5, { mode: 'exact-int' })).toMatchObject({ ok: false });

    expect(
      verifyLogicParity(
        { sums: new Float32Array([1.25, -2.5]), count: 2 },
        { sums: new Float32Array([1.25, -2.5]), count: 2 },
        { mode: '0-ulp' },
      ).ok,
    ).toBe(true);
    expect(
      verifyLogicParity(new Float32Array([1.0, 2.0]), new Float32Array([1.0, 2.0001]), {
        mode: '0-ulp',
      }),
    ).toMatchObject({ ok: false });

    expect(
      verifyLogicParity(new Float32Array([1.0, 2.0]), new Float32Array([1.0004, 1.9997]), {
        mode: 'max-abs-diff',
        maxAbsDiff: 1e-3,
      }).ok,
    ).toBe(true);
    expect(
      verifyLogicParity(new Float32Array([1.0, 2.0]), new Float32Array([1.0, 2.01]), {
        mode: 'max-abs-diff',
        maxAbsDiff: 1e-3,
      }),
    ).toMatchObject({ ok: false });

    expect(
      verifyLogicParity([1, 2], [2, 1], {
        mode: 'custom',
        verify: (actual, expected) => actual.length === expected.length || 'length mismatch',
      }).ok,
    ).toBe(true);
  });
});

describe('runLogicBench (#5853)', () => {
  it('enforces mandatory parity before timing/speedups and still tears down states on failure', async () => {
    const timedCalls: string[] = [];
    const tornDown: string[] = [];

    await expect(
      runLogicBench(
        {
          id: 'broken-simd',
          domain: 'render',
          parity: { mode: 'max-abs-diff', maxAbsDiff: 1e-4 },
          parityInputs: [new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6])],
          variants: [
            defineLogicVariant({
              id: 'pure-ts',
              kind: 'ts',
              init: () => ({ id: 'ts' }),
              teardown: (s) => {
                tornDown.push(s.id);
              },
              run: (buf: Float32Array) => {
                timedCalls.push('ts');
                return (buf[0] ?? 0) + (buf[1] ?? 0) + (buf[2] ?? 0);
              },
            }),
            defineLogicVariant({
              id: 'bad-wasm',
              kind: 'wasmSimd',
              init: () => ({ id: 'bad' }),
              teardown: (s) => {
                tornDown.push(s.id);
              },
              run: (buf: Float32Array) => {
                timedCalls.push('bad');
                return (buf[0] ?? 0) === 4 ? 999 : (buf[0] ?? 0) + (buf[1] ?? 0) + (buf[2] ?? 0);
              },
            }),
          ],
        },
        { cycles: 4, warmupCycles: 1 },
      ),
    ).rejects.toThrow(LogicBenchParityError);

    // Only the parity checks ran (case 0 matched, case 1 threw before warmup/ABBA loops).
    expect(timedCalls).toEqual(['ts', 'bad', 'ts', 'bad']);
    expect(tornDown).toEqual(['ts', 'bad']);
  });

  it('schedules palindromic ABBA across 4 variants, computes p50/p95/IQR/overlap/speedupX, allocs & lifecycle breakEvenCalls', async () => {
    const callOrder: string[] = [];
    let clockMs = 0;
    let heapBytes = 10_000;

    const variantCostMs: Record<string, number> = {
      'pure-ts': 0.8,
      'algo-v2': 0.4,
      'wasm-scalar': 0.25,
      'wasm-simd': 0.1,
    };
    const variantAllocPerCall: Record<string, number> = {
      'pure-ts': 64,
      'algo-v2': 16,
      'wasm-scalar': 0,
      'wasm-simd': 0,
    };

    const makeVariant = (
      id: string,
      kind: 'ts' | 'algoV2' | 'wasmScalar' | 'wasmSimd',
      wireBytesGz: number | null,
      linearMemPages: number | null,
      initCostMs: number | null,
    ) =>
      defineLogicVariant<readonly number[], number, { readonly ready: boolean }>({
        id,
        kind,
        lifecycle: { wireBytesGz, linearMemPages },
        init:
          initCostMs === null
            ? undefined
            : () => {
                clockMs += initCostMs;
                return { ready: true };
              },
        run: (arr) => {
          callOrder.push(id);
          clockMs += variantCostMs[id] ?? 0.5;
          heapBytes += variantAllocPerCall[id] ?? 0;
          let sum = 0;
          for (let i = 0; i < arr.length; i++) sum += arr[i] ?? 0;
          return sum;
        },
      });

    const report = await runLogicBench(
      {
        id: 'sum-kernel',
        domain: 'math-noise',
        label: 'Sum Kernel (4-way)',
        referenceVariantId: 'pure-ts',
        parity: { mode: 'exact-int' },
        input: [10, 20, 30, 40],
        variants: [
          makeVariant('pure-ts', 'ts', null, null, null),
          makeVariant('algo-v2', 'algoV2', null, null, null),
          makeVariant('wasm-scalar', 'wasmScalar', 920, 1, 0.7),
          makeVariant('wasm-simd', 'wasmSimd', 1140, 1, 1.4),
        ],
      },
      {
        cycles: 4,
        warmupCycles: 1,
        iterationsPerSample: 2,
        now: () => clockMs,
        measureHeapBytes: () => heapBytes,
      },
    );

    const firstCycleStart = 4 + 16;
    const firstCycleIds = callOrder.slice(firstCycleStart, firstCycleStart + 16);
    expect(firstCycleIds).toEqual([
      'pure-ts',
      'pure-ts',
      'algo-v2',
      'algo-v2',
      'wasm-scalar',
      'wasm-scalar',
      'wasm-simd',
      'wasm-simd',
      'wasm-simd',
      'wasm-simd',
      'wasm-scalar',
      'wasm-scalar',
      'algo-v2',
      'algo-v2',
      'pure-ts',
      'pure-ts',
    ]);

    expect(report.v).toBe(1);
    expect(report.schedule).toEqual({
      pattern: 'ABBA',
      cycles: 4,
      warmupCycles: 1,
      iterationsPerSample: 2,
      samplesPerVariant: 8,
    });
    expect(report.parity).toEqual({
      mode: 'exact-int',
      passed: true,
      checkedVariants: ['algo-v2', 'wasm-scalar', 'wasm-simd'],
      caseCount: 1,
    });
    expect(report.bestVariantId).toBe('wasm-simd');

    const byId = new Map(report.variants.map((v) => [v.id, v]));
    const ref = byId.get('pure-ts');
    const simd = byId.get('wasm-simd');
    expect(ref).toBeDefined();
    expect(simd).toBeDefined();
    if (!ref || !simd) return;

    expect(ref.p50Us).toBeCloseTo(800, 6);
    expect(ref.p95Us).toBeCloseTo(800, 6);
    expect(ref.speedupX).toBe(1);
    expect(ref.iqrOverlap).toBe(false);
    expect(ref.allocBytesPerCall).toBeCloseTo(64, 6);
    expect(ref.lifecycle).toEqual({
      wireBytesGz: null,
      coldInitMs: null,
      linearMemPages: null,
      breakEvenCalls: null,
    });

    expect(simd.p50Us).toBeCloseTo(100, 6);
    expect(simd.speedupX).toBeCloseTo(8, 6);
    expect(simd.iqr.q1Us).toBeCloseTo(100, 6);
    expect(simd.iqr.q3Us).toBeCloseTo(100, 6);
    expect(simd.iqr.iqrUs).toBeCloseTo(0, 6);
    expect(simd.iqrOverlap).toBe(false);
    expect(simd.allocBytesPerCall).toBe(0);
    // coldInitMs ~ 1.4 ms (1400 us), savings = 800 - 100 = 700 us/call => 2 calls
    expect(simd.lifecycle.wireBytesGz).toBe(1140);
    expect(simd.lifecycle.coldInitMs).toBeCloseTo(1.4, 6);
    expect(simd.lifecycle.linearMemPages).toBe(1);
    expect(simd.lifecycle.breakEvenCalls).toBe(2);

    const roundTripped = JSON.parse(JSON.stringify(report)) as typeof report;
    expect(roundTripped).toEqual(report);
  });

  it('detects overlapping IQRs accurately and returns null allocs when heap probe is unavailable', async () => {
    const samplesA = [10, 12, 14, 16, 10, 12, 14, 16];
    const samplesB = [11, 13, 15, 17, 11, 13, 15, 17];
    let idxA = 0;
    let idxB = 0;
    let t = 0;

    const report = await runLogicBench(
      {
        id: 'overlap-check',
        domain: 'sim',
        parity: { mode: 'exact-int' },
        input: 7,
        variants: [
          {
            id: 'a',
            kind: 'ts',
            run: (x) => {
              t += (samplesA[idxA++ % samplesA.length] ?? 12) / 1000;
              return x * 2;
            },
          },
          {
            id: 'b',
            kind: 'algoV2',
            run: (x) => {
              t += (samplesB[idxB++ % samplesB.length] ?? 13) / 1000;
              return x + x;
            },
          },
        ],
      },
      {
        cycles: 4,
        warmupCycles: 0,
        iterationsPerSample: 1,
        now: () => t,
        measureHeapBytes: () => null,
      },
    );

    const b = report.variants.find((v) => v.id === 'b');
    expect(b?.iqrOverlap).toBe(true);
    expect(b?.allocBytesPerCall).toBeNull();
  });
});

// Verifies lazy per-module Wasm decoding/compilation/instantiation, live binding replacement,
// lazy batch Float64Array scratch view allocation, and pre-compiled module seeding (#342),
// plus OOM RangeError pure-TS fallback without retry storms (#3686).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { datan as tsAtan, datan2 as tsAtan2 } from './atan.ts';
import { dexp as tsExp } from './exp.ts';
import { dhypot as tsHypot } from './hypot.ts';
import { dlog as tsLog } from './log.ts';
import { dpow as tsPow } from './pow.ts';
import { dcos as tsCos, dsin as tsSin, dtan as tsTan } from './trig.ts';

interface Counters {
  atob: number;
  module: number;
  instance: number;
  scratchViews: number;
}

async function withInstrumentedEnv(
  fn: (counts: Counters, loadFresh: () => Promise<typeof import('./index.ts')>) => Promise<void>,
): Promise<void> {
  const counts: Counters = { atob: 0, module: 0, instance: 0, scratchViews: 0 };
  const origAtob = globalThis.atob;
  const origModule = WebAssembly.Module;
  const origInstance = WebAssembly.Instance;
  const origFloat64Array = globalThis.Float64Array;

  globalThis.atob = (data: string) => {
    counts.atob++;
    return origAtob(data);
  };
  WebAssembly.Module = new Proxy(origModule, {
    construct(target, args, newTarget) {
      counts.module++;
      return Reflect.construct(target, args, newTarget);
    },
  });
  WebAssembly.Instance = new Proxy(origInstance, {
    construct(target, args, newTarget) {
      counts.instance++;
      return Reflect.construct(target, args, newTarget);
    },
  });
  globalThis.Float64Array = new Proxy(origFloat64Array, {
    construct(target, args, newTarget) {
      if (args.length === 3 && args[1] >= 4096 && args[2] === 4096) {
        counts.scratchViews++;
      }
      return Reflect.construct(target, args, newTarget);
    },
  });

  try {
    await fn(counts, async () => {
      vi.resetModules();
      return import('./index.ts');
    });
  } finally {
    globalThis.atob = origAtob;
    WebAssembly.Module = origModule;
    WebAssembly.Instance = origInstance;
    globalThis.Float64Array = origFloat64Array;
    vi.resetModules();
  }
}

afterEach(() => {
  vi.resetModules();
});

describe('detmath lazy WebAssembly runtime (#342)', () => {
  it('does zero decoding, compilation, instantiation, or scratch-view allocation on import', async () => {
    await withInstrumentedEnv(async (counts, loadFresh) => {
      await loadFresh();
      expect(counts).toEqual({ atob: 0, module: 0, instance: 0, scratchViews: 0 });
    });
  });

  it('compiles only pow on first dpow call and patches the live export binding', async () => {
    await withInstrumentedEnv(async (counts, loadFresh) => {
      const mod = await loadFresh();
      const before = mod.dpow;
      expect(mod.dpow(2, 10)).toBe(1024);
      expect(counts).toEqual({ atob: 1, module: 1, instance: 1, scratchViews: 0 });
      expect(mod.dpow).not.toBe(before);
      // Holding a reference captured before initialization still works with no recompilation.
      expect(before(2, 10)).toBe(1024);
      expect(mod.dpow(3, 4)).toBe(81);
      expect(counts).toEqual({ atob: 1, module: 1, instance: 1, scratchViews: 0 });
    });
  });

  it('compiles only elem on first dexp call and live-binds sibling elem exports', async () => {
    await withInstrumentedEnv(async (counts, loadFresh) => {
      const mod = await loadFresh();
      const logBefore = mod.dlog;
      expect(mod.dexp(0)).toBe(1);
      expect(counts).toEqual({ atob: 1, module: 1, instance: 1, scratchViews: 0 });
      expect(mod.dlog).not.toBe(logBefore);
      expect(mod.dlog(1)).toBe(0);
      expect(mod.dhypot(3, 4)).toBe(5);
      expect(counts).toEqual({ atob: 1, module: 1, instance: 1, scratchViews: 0 });
    });
  });

  it('compiles only rempio2 + trig on first dsin call and leaves elem/pow untouched', async () => {
    await withInstrumentedEnv(async (counts, loadFresh) => {
      const mod = await loadFresh();
      const cosBefore = mod.dcos;
      expect(mod.dsin(0)).toBe(0);
      expect(counts).toEqual({ atob: 2, module: 2, instance: 2, scratchViews: 0 });
      expect(mod.dcos).not.toBe(cosBefore);
      expect(mod.dcos(0)).toBe(1);
      expect(mod.dtan(0)).toBe(0);
      expect(counts).toEqual({ atob: 2, module: 2, instance: 2, scratchViews: 0 });
    });
  });

  it('allocates batch Float64Array scratch views lazily per module and reuses them', async () => {
    await withInstrumentedEnv(async (counts, loadFresh) => {
      const mod = await loadFresh();
      const xs = new Float64Array([0, 0.5, 1]);
      const ys = new Float64Array([1, 2, 3]);
      const out = new Float64Array(3);

      mod.dsinBatch(xs, out);
      expect(counts).toEqual({ atob: 2, module: 2, instance: 2, scratchViews: 2 });
      mod.dcosBatch(xs, out);
      expect(counts).toEqual({ atob: 2, module: 2, instance: 2, scratchViews: 2 });

      mod.dpowBatch(xs, ys, out);
      expect(counts).toEqual({ atob: 3, module: 3, instance: 3, scratchViews: 5 });
      mod.dpowBatch(xs, ys, out);
      expect(counts).toEqual({ atob: 3, module: 3, instance: 3, scratchViews: 5 });

      mod.dexpBatch(xs, out);
      expect(counts).toEqual({ atob: 4, module: 4, instance: 4, scratchViews: 8 });
      mod.datan2Batch(ys, xs, out);
      expect(counts).toEqual({ atob: 4, module: 4, instance: 4, scratchViews: 8 });
    });
  });

  it('exports compiled modules without instantiating them and seeds a fresh realm with zero decode/compile', async () => {
    await withInstrumentedEnv(async (counts, loadFresh) => {
      const producer = await loadFresh();
      const modules = producer.getDetmathWasmModules();
      expect(counts).toEqual({ atob: 4, module: 4, instance: 0, scratchViews: 0 });

      const consumer = await loadFresh();
      counts.atob = 0;
      counts.module = 0;
      counts.instance = 0;
      counts.scratchViews = 0;

      consumer.seedDetmathWasmModules(modules);
      expect(counts).toEqual({ atob: 0, module: 0, instance: 0, scratchViews: 0 });

      expect(consumer.dsin(0.75)).toBe(producer.dsin(0.75));
      expect(consumer.dpow(1.5, 2.5)).toBe(producer.dpow(1.5, 2.5));
      expect(consumer.dexp(0.5)).toBe(producer.dexp(0.5));
      expect(counts.atob).toBe(0);
      expect(counts.module).toBe(0);
    });
  });

  it('ignores malformed or non-Module entries passed to seedDetmathWasmModules (#734)', async () => {
    await withInstrumentedEnv(async (_counts, loadFresh) => {
      const mod = await loadFresh();
      mod.seedDetmathWasmModules(
        null as unknown as Partial<import('./index.ts').DetmathWasmModules>,
      );
      mod.seedDetmathWasmModules({
        elem: {} as unknown as WebAssembly.Module,
        pow: 'bad' as unknown as WebAssembly.Module,
        rempio2: 42 as unknown as WebAssembly.Module,
        trig: null as unknown as WebAssembly.Module,
      });
      // Malformed entries must not poison the lazy compilation fallback.
      expect(mod.dexp(0)).toBe(1);
      expect(mod.dpow(2, 8)).toBe(256);
      expect(mod.dsin(0)).toBe(0);
    });
  });

  it('rejects swapped or foreign WebAssembly.Module instances passed to seedDetmathWasmModules (#2009)', async () => {
    await withInstrumentedEnv(async (_counts, loadFresh) => {
      const producer = await loadFresh();
      const valid = producer.getDetmathWasmModules();

      const consumer = await loadFresh();
      // Pass modules into the wrong slots: must be ignored instead of poisoning live bindings.
      consumer.seedDetmathWasmModules({
        elem: valid.pow,
        pow: valid.rempio2,
        rempio2: valid.trig,
        trig: valid.elem,
      });
      expect(consumer.dexp(0)).toBe(1);
      expect(consumer.dlog(1)).toBe(0);
      expect(consumer.dpow(2, 8)).toBe(256);
      expect(consumer.dsin(0)).toBe(0);
      expect(consumer.dcos(0)).toBe(1);
    });
  });

  it('validates batch lengths and short-circuits empty batches before lazy WASM init or default allocation (#2009)', async () => {
    await withInstrumentedEnv(async (counts, loadFresh) => {
      const mod = await loadFresh();
      const empty = new Float64Array(0);
      const small = new Float64Array(2);
      const big = new Float64Array(5);

      // Mismatched lengths or undersized outputs throw RangeError with zero WASM init.
      expect(() => mod.dsinBatch(big, small)).toThrow(RangeError);
      expect(() => mod.dexpBatch(big, small)).toThrow(RangeError);
      expect(() => mod.dpowBatch(big, small)).toThrow(RangeError);
      expect(() => mod.datan2Batch(big, big, small)).toThrow(RangeError);
      expect(counts).toEqual({ atob: 0, module: 0, instance: 0, scratchViews: 0 });

      // Empty batches return immediately with zero WASM init or scratch allocation.
      const outUnary = mod.dsinBatch(empty);
      expect(outUnary.length).toBe(0);
      const outBinary = mod.dpowBatch(empty, empty, small);
      expect(outBinary).toBe(small);
      expect(counts).toEqual({ atob: 0, module: 0, instance: 0, scratchViews: 0 });
    });
  });

  it('falls back cleanly to bit-exact TS and caches failure when WebAssembly.Instance throws OOM (#3686)', async () => {
    const origInstance = WebAssembly.Instance;
    let instanceAttempts = 0;
    WebAssembly.Instance = new Proxy(origInstance, {
      construct() {
        instanceAttempts++;
        throw new RangeError(
          'WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance',
        );
      },
    });

    try {
      vi.resetModules();
      const mod = await import('./index.ts');
      const capturedDexp = mod.dexp;
      const capturedDpow = mod.dpow;
      const capturedDsin = mod.dsin;

      // First calls trigger OOM once per root module (elem, pow, rempio2) and switch live bindings to TS.
      expect(capturedDexp(0.75)).toBe(tsExp(0.75));
      expect(mod.dlog(2.5)).toBe(tsLog(2.5));
      expect(mod.dhypot(3, 4)).toBe(tsHypot(3, 4));
      expect(mod.datan(0.5)).toBe(tsAtan(0.5));
      expect(mod.datan2(1.2, -0.7)).toBe(tsAtan2(1.2, -0.7));

      expect(capturedDpow(1.5, 2.5)).toBe(tsPow(1.5, 2.5));
      expect(capturedDsin(0.9)).toBe(tsSin(0.9));
      expect(mod.dcos(0.9)).toBe(tsCos(0.9));
      expect(mod.dtan(0.9)).toBe(tsTan(0.9));

      const attemptsAfterScalar = instanceAttempts;
      expect(attemptsAfterScalar).toBe(3);

      // Repeat scalar + captured + all 7 batch calls must stay bit-exact and NEVER retry WebAssembly.Instance.
      expect(capturedDexp(1.25)).toBe(tsExp(1.25));
      expect(capturedDpow(2, 5)).toBe(tsPow(2, 5));
      expect(capturedDsin(-0.4)).toBe(tsSin(-0.4));

      const xs = new Float64Array([-1.1, 0.25, 0.75, 2.5]);
      const ys = new Float64Array([0.5, 1.5, -0.5, 3.0]);
      expect(Array.from(mod.dsinBatch(xs))).toEqual(Array.from(xs, tsSin));
      expect(Array.from(mod.dcosBatch(xs))).toEqual(Array.from(xs, tsCos));
      expect(Array.from(mod.dtanBatch(xs))).toEqual(Array.from(xs, tsTan));
      expect(Array.from(mod.dexpBatch(xs))).toEqual(Array.from(xs, tsExp));
      expect(Array.from(mod.dlogBatch(ys.map(Math.abs)))).toEqual(
        Array.from(ys.map(Math.abs), tsLog),
      );
      expect(Array.from(mod.dpowBatch(ys.map(Math.abs), xs))).toEqual(
        Array.from(ys, (y, i) => tsPow(Math.abs(y), xs[i] as number)),
      );
      expect(Array.from(mod.datan2Batch(ys, xs))).toEqual(
        Array.from(ys, (y, i) => tsAtan2(y, xs[i] as number)),
      );

      // Forward-overlapping subarray output must still match non-overlapping results.
      const overlapBuf = new Float64Array([0.1, 0.2, 0.3, 0.4, 0.5]);
      mod.dsinBatch(overlapBuf.subarray(0, 4), overlapBuf.subarray(1, 5));
      expect(Array.from(overlapBuf.subarray(1, 5))).toEqual([0.1, 0.2, 0.3, 0.4].map(tsSin));

      expect(instanceAttempts).toBe(attemptsAfterScalar);
    } finally {
      WebAssembly.Instance = origInstance;
      vi.resetModules();
    }
  });

  it('handles partial OOM when rempio2 instantiates but trig OOMs without retry storms (#3686)', async () => {
    const origInstance = WebAssembly.Instance;
    let instanceAttempts = 0;
    WebAssembly.Instance = new Proxy(origInstance, {
      construct(target, args, newTarget) {
        instanceAttempts++;
        if (instanceAttempts === 2) {
          throw new RangeError('WebAssembly.Instance(): Out of memory');
        }
        return Reflect.construct(target, args, newTarget);
      },
    });

    try {
      vi.resetModules();
      const mod = await import('./index.ts');
      expect(mod.dsin(0.6)).toBe(tsSin(0.6));
      expect(mod.dcos(0.6)).toBe(tsCos(0.6));
      expect(mod.dtan(0.6)).toBe(tsTan(0.6));
      expect(Array.from(mod.dsinBatch(new Float64Array([0.3, 1.1])))).toEqual([
        tsSin(0.3),
        tsSin(1.1),
      ]);
      expect(instanceAttempts).toBe(2);
    } finally {
      WebAssembly.Instance = origInstance;
      vi.resetModules();
    }
  });

  it('decodes and compiles all four WASM modules via pure-JS B64_LUT when globalThis.atob is absent', async () => {
    const origAtob = globalThis.atob;
    (globalThis as { atob?: typeof atob }).atob = undefined;
    try {
      vi.resetModules();
      const mod = await import('./index.ts');
      const mods = mod.getDetmathWasmModules();
      expect(mods.elem).toBeInstanceOf(WebAssembly.Module);
      expect(mods.pow).toBeInstanceOf(WebAssembly.Module);
      expect(mods.rempio2).toBeInstanceOf(WebAssembly.Module);
      expect(mods.trig).toBeInstanceOf(WebAssembly.Module);
      expect(mod.dsin(0.75)).toBe(tsSin(0.75));
      expect(mod.dexp(0.5)).toBe(tsExp(0.5));
      expect(mod.dpow(1.5, 2.5)).toBe(tsPow(1.5, 2.5));
      expect(mod.datan2(1.2, -0.7)).toBe(tsAtan2(1.2, -0.7));
    } finally {
      globalThis.atob = origAtob;
      vi.resetModules();
    }
  });

  it('handles missing globalThis.WebAssembly in seedDetmathWasmModules and falls back cleanly on runtime batch errors', async () => {
    const origWebAssembly = globalThis.WebAssembly;
    (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly = undefined;
    try {
      vi.resetModules();
      const mod = await import('./index.ts');
      expect(() =>
        mod.seedDetmathWasmModules({ elem: {} as unknown as WebAssembly.Module }),
      ).not.toThrow();
      expect(mod.dsin(0.5)).toBe(tsSin(0.5));
      expect(mod.dexp(0.5)).toBe(tsExp(0.5));
      expect(mod.dpow(2, 5)).toBe(tsPow(2, 5));
    } finally {
      globalThis.WebAssembly = origWebAssembly;
      vi.resetModules();
    }

    // Runtime error during batch scratch-view construction must fall back bit-identically to TS (incl. forward overlap).
    const origFloat64Array = globalThis.Float64Array;
    globalThis.Float64Array = new Proxy(origFloat64Array, {
      construct(target, args, newTarget) {
        if (args.length === 3 && args[1] >= 4096 && args[2] === 4096) {
          throw new RangeError('Simulated scratch view OOM');
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      vi.resetModules();
      const mod = await import('./index.ts');
      const xs = new origFloat64Array([-1.1, 0.25, 0.75, 2.5]);
      const pos = new origFloat64Array([0.5, 1.5, 2.25, 3.0]);
      expect(Array.from(mod.dsinBatch(xs))).toEqual(Array.from(xs, tsSin));
      expect(Array.from(mod.dcosBatch(xs))).toEqual(Array.from(xs, tsCos));
      expect(Array.from(mod.dtanBatch(xs))).toEqual(Array.from(xs, tsTan));
      expect(Array.from(mod.dexpBatch(xs))).toEqual(Array.from(xs, tsExp));
      expect(Array.from(mod.dlogBatch(pos))).toEqual(Array.from(pos, tsLog));
      expect(Array.from(mod.dpowBatch(pos, xs))).toEqual(
        Array.from(pos, (v, i) => tsPow(v, xs[i] as number)),
      );
      expect(Array.from(mod.datan2Batch(pos, xs))).toEqual(
        Array.from(pos, (v, i) => tsAtan2(v, xs[i] as number)),
      );
      const shared = new origFloat64Array([0.1, 0.2, 0.3, 0.4, 0.5]);
      mod.dexpBatch(shared.subarray(0, 4), shared.subarray(1, 5));
      expect(Array.from(shared.subarray(1, 5))).toEqual([0.1, 0.2, 0.3, 0.4].map(tsExp));
    } finally {
      globalThis.Float64Array = origFloat64Array;
      vi.resetModules();
    }
  });

  it('recovers live WASM bindings when seedDetmathWasmModules runs after dynamic-compile failure and ignores inherited prototype entries', async () => {
    const producer = await import('./index.ts');
    const precompiled = producer.getDetmathWasmModules();

    const origModule = WebAssembly.Module;
    const origInstance = WebAssembly.Instance;
    let instancesCreated = 0;
    WebAssembly.Module = new Proxy(origModule, {
      construct() {
        throw new WebAssembly.CompileError('Dynamic Wasm compilation disabled');
      },
    });
    WebAssembly.Instance = new Proxy(origInstance, {
      construct(target, args, newTarget) {
        instancesCreated++;
        return Reflect.construct(target, args, newTarget);
      },
    });

    try {
      vi.resetModules();
      const mod = await import('./index.ts');
      // Dynamic compile fails -> all slots fall back to TS.
      expect(mod.dexp(0.5)).toBe(tsExp(0.5));
      expect(mod.dpow(2, 5)).toBe(tsPow(2, 5));
      expect(mod.dsin(0.5)).toBe(tsSin(0.5));
      expect(instancesCreated).toBe(0);

      // Inherited prototype entries must be ignored.
      mod.seedDetmathWasmModules(
        Object.create(precompiled) as Partial<import('./index.ts').DetmathWasmModules>,
      );
      expect(mod.dexp(0.5)).toBe(tsExp(0.5));
      expect(instancesCreated).toBe(0);

      // Seeding own pre-compiled modules resets failed flags and restores live WASM bindings.
      mod.seedDetmathWasmModules(precompiled);
      expect(mod.dexp(0.5)).toBe(tsExp(0.5));
      expect(mod.dpow(2, 5)).toBe(tsPow(2, 5));
      expect(mod.dsin(0.5)).toBe(tsSin(0.5));
      expect(instancesCreated).toBe(4);
    } finally {
      WebAssembly.Module = origModule;
      WebAssembly.Instance = origInstance;
      vi.resetModules();
    }
  });

  it('resumes TS fallback from the failing chunk on mid-batch WASM errors without double-transforming in-place inputs', async () => {
    const n = 5000;
    let unaryWrites = 0;
    let binaryWrites = 0;
    const origInstance = WebAssembly.Instance;
    WebAssembly.Instance = new Proxy(origInstance, {
      construct(target, args, newTarget) {
        const inst = Reflect.construct(target, args, newTarget) as WebAssembly.Instance;
        const rawExports = inst.exports as Record<string, unknown>;
        const wrappedExports: Record<string, unknown> = { ...rawExports };
        if (typeof rawExports.dsin_batch === 'function') {
          const origFn = rawExports.dsin_batch as (a: number, b: number, c: number) => void;
          wrappedExports.dsin_batch = (inPtr: number, outPtr: number, len: number) => {
            unaryWrites++;
            if (unaryWrites === 2) throw new Error('Simulated mid-batch WASM trap');
            return origFn(inPtr, outPtr, len);
          };
        }
        if (typeof rawExports.dpow_batch === 'function') {
          const origFn = rawExports.dpow_batch as (
            a: number,
            b: number,
            c: number,
            d: number,
          ) => void;
          wrappedExports.dpow_batch = (aPtr: number, bPtr: number, outPtr: number, len: number) => {
            binaryWrites++;
            if (binaryWrites === 2) throw new Error('Simulated mid-batch WASM trap');
            return origFn(aPtr, bPtr, outPtr, len);
          };
        }
        return { exports: wrappedExports } as unknown as WebAssembly.Instance;
      },
    });

    try {
      vi.resetModules();
      const mod = await import('./index.ts');

      // In-place unary batch (> 4096 chunk): chunk 0 writes [0..4095], chunk 1 throws.
      const xOrig = Float64Array.from({ length: n }, (_, i) => (i - 2500) * 0.013);
      const xInPlace = new Float64Array(xOrig);
      mod.dsinBatch(xInPlace, xInPlace);
      for (const i of [0, 1, 2048, 4095, 4096, 4097, n - 1]) {
        expect(xInPlace[i]).toBe(tsSin(xOrig[i] as number));
      }

      // In-place binary batch (> 4096 chunk): chunk 0 writes a[0..4095], chunk 1 throws.
      const aOrig = Float64Array.from({ length: n }, (_, i) => 1.1 + (i % 97) * 0.02);
      const bOrig = Float64Array.from({ length: n }, (_, i) => 0.5 + (i % 13) * 0.15);
      const aInPlace = new Float64Array(aOrig);
      mod.dpowBatch(aInPlace, bOrig, aInPlace);
      for (const i of [0, 1, 2048, 4095, 4096, 4097, n - 1]) {
        expect(aInPlace[i]).toBe(tsPow(aOrig[i] as number, bOrig[i] as number));
      }
    } finally {
      WebAssembly.Instance = origInstance;
      vi.resetModules();
    }
  });
});

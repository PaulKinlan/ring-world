// Unified ABBA logic benchmark & mandatory variant parity contract (Wave 43-A1, #5853).
// Layer 0 pure module: zero 3P dependencies, zero Node-only hard imports (Node + browser safe).
import {
  LogicBenchParityError,
  type LogicParitySpec,
  type ParityCheckOutcome,
  verifyLogicParity,
} from './parity.ts';

export { LogicBenchParityError, type LogicParitySpec, type ParityCheckOutcome, verifyLogicParity };

export type LogicVariantKind =
  | 'ts'
  | 'algoV2'
  | 'wasmScalar'
  | 'wasmSimd'
  | 'pure-ts'
  | 'algo-ts'
  | 'wasm-scalar'
  | 'wasm-v128-simd'
  | (string & {});

export interface LogicVariantLifecycle {
  readonly wireBytesGz?: number | null;
  readonly coldInitMs?: number | null;
  readonly linearMemPages?: number | null;
  readonly breakEvenCalls?: number | null;
}

export interface LogicBenchVariant<TIn = unknown, TOut = unknown, TState = unknown> {
  readonly id: string;
  readonly kind: LogicVariantKind;
  readonly label?: string;
  readonly lifecycle?: LogicVariantLifecycle;
  readonly init?: () => TState | Promise<TState>;
  readonly teardown?: (state: TState) => void | Promise<void>;
  readonly run: (input: TIn, state: TState) => TOut;
  /** Optional hook when parity needs a distinct defensive snapshot/copy; defaults to `run`. */
  readonly parityRun?: (input: TIn, state: TState) => TOut;
}

/** Type-erasing helper for variants carrying custom typed `init`/`teardown` state. */
export function defineLogicVariant<TIn, TOut, TState>(
  variant: LogicBenchVariant<TIn, TOut, TState>,
): LogicBenchVariant<TIn, TOut, unknown> {
  return {
    id: variant.id,
    kind: variant.kind,
    label: variant.label,
    lifecycle: variant.lifecycle,
    init: variant.init,
    teardown: variant.teardown ? (s) => variant.teardown?.(s as TState) : undefined,
    run: (input, s) => variant.run(input, s as TState),
    parityRun: variant.parityRun
      ? (input, s) => variant.parityRun?.(input, s as TState) as TOut
      : undefined,
  };
}

export interface LogicBenchSpec<TIn = unknown, TOut = unknown> {
  readonly id: string;
  readonly domain: string;
  readonly label?: string;
  readonly referenceVariantId?: string;
  readonly parity: LogicParitySpec<TOut>;
  readonly input?: TIn;
  readonly makeInput?: () => TIn;
  readonly parityInputs?: readonly TIn[];
  readonly variants: readonly LogicBenchVariant<TIn, TOut, unknown>[];
  readonly cycles?: number;
  readonly warmupCycles?: number;
  readonly iterationsPerSample?: number;
}

export interface LogicBenchDefinition<TIn = unknown, TOut = unknown>
  extends LogicBenchSpec<TIn, TOut> {
  readonly label: string;
  readonly referenceVariantId: string;
}

export interface RunLogicBenchOptions {
  readonly cycles?: number;
  readonly warmupCycles?: number;
  readonly iterationsPerSample?: number;
  readonly measureAlloc?: boolean;
  readonly now?: () => number;
  readonly measureHeapBytes?: () => number | null;
}

export interface LogicVariantIqr {
  readonly q1Us: number;
  readonly q3Us: number;
  readonly iqrUs: number;
}

export interface LogicVariantLifecycleSummary {
  readonly wireBytesGz: number | null;
  readonly coldInitMs: number | null;
  readonly linearMemPages: number | null;
  readonly breakEvenCalls: number | null;
}

export interface LogicVariantResult {
  readonly id: string;
  readonly kind: LogicVariantKind;
  readonly label: string;
  readonly parityPassed: boolean;
  readonly samplesUs: readonly number[];
  readonly minUs: number;
  readonly p50Us: number;
  readonly p95Us: number;
  readonly maxUs: number;
  readonly iqr: LogicVariantIqr;
  readonly iqrOverlap: boolean;
  readonly speedupX: number;
  readonly allocBytesPerCall: number | null;
  readonly lifecycle: LogicVariantLifecycleSummary;
}

export interface LogicBenchReport {
  readonly v: 1;
  readonly id: string;
  readonly domain: string;
  readonly label: string;
  readonly referenceVariantId: string;
  readonly parity: {
    readonly mode: LogicParitySpec['mode'];
    readonly passed: true;
    readonly checkedVariants: readonly string[];
    readonly caseCount: number;
  };
  readonly schedule: {
    readonly pattern: 'ABBA';
    readonly cycles: number;
    readonly warmupCycles: number;
    readonly iterationsPerSample: number;
    readonly samplesPerVariant: number;
  };
  readonly variants: readonly LogicVariantResult[];
  readonly bestVariantId: string;
}

const DEFAULT_CYCLES = 9;
const DEFAULT_WARMUP_CYCLES = 2;
const DEFAULT_ITERS_PER_SAMPLE = 1;
const MAX_CYCLES = 10_000;
const MAX_WARMUPS = 1_000;
const MAX_ITERS = 10_000_000;

let logicBenchSink: unknown;

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

function defaultNow(): number {
  return performance.now();
}

function defaultMeasureHeapBytes(): number | null {
  const proc = (
    globalThis as {
      process?: { memoryUsage?: () => { heapUsed?: number } };
    }
  ).process;
  if (!proc || typeof proc.memoryUsage !== 'function') return null;
  try {
    const used = proc.memoryUsage().heapUsed;
    return typeof used === 'number' && Number.isFinite(used) ? used : null;
  } catch {
    return null;
  }
}

/** Validates and normalizes a declarative `LogicBenchDefinition`. */
export function defineLogicBench<TIn = unknown, TOut = unknown>(
  spec: LogicBenchSpec<TIn, TOut>,
): LogicBenchDefinition<TIn, TOut> {
  if (!spec || typeof spec !== 'object') {
    throw new TypeError('defineLogicBench: expected spec object');
  }
  const id = typeof spec.id === 'string' ? spec.id.trim() : '';
  const domain = typeof spec.domain === 'string' ? spec.domain.trim() : '';
  if (!id) throw new TypeError('defineLogicBench: non-empty id is required');
  if (!domain) throw new TypeError('defineLogicBench: non-empty domain is required');
  if (!Array.isArray(spec.variants) || spec.variants.length === 0) {
    throw new TypeError('defineLogicBench: at least one variant is required');
  }
  const seen = new Set<string>();
  for (const v of spec.variants) {
    const vid = typeof v?.id === 'string' ? v.id.trim() : '';
    if (!vid) throw new TypeError('defineLogicBench: variant must have non-empty id');
    if (seen.has(vid)) throw new TypeError(`defineLogicBench: duplicate variant id "${vid}"`);
    seen.add(vid);
    if (typeof v.run !== 'function') {
      throw new TypeError(`defineLogicBench: variant "${vid}" must provide run()`);
    }
  }
  const refId = spec.referenceVariantId ?? spec.variants[0]?.id ?? '';
  if (!seen.has(refId)) {
    throw new TypeError(`defineLogicBench: referenceVariantId "${refId}" not found in variants`);
  }
  if (!spec.parity || typeof spec.parity !== 'object') {
    throw new TypeError('defineLogicBench: parity spec is required');
  }
  if (
    spec.parity.mode === 'max-abs-diff' &&
    (!Number.isFinite(spec.parity.maxAbsDiff) || spec.parity.maxAbsDiff < 0)
  ) {
    throw new TypeError('defineLogicBench: maxAbsDiff must be a non-negative finite number');
  }
  if (spec.parity.mode === 'custom' && typeof spec.parity.verify !== 'function') {
    throw new TypeError('defineLogicBench: custom parity requires verify()');
  }

  return Object.freeze({
    ...spec,
    id,
    domain,
    label: typeof spec.label === 'string' && spec.label.trim() ? spec.label.trim() : id,
    referenceVariantId: refId,
    variants: Object.freeze([...spec.variants]),
  });
}

function quantile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0] ?? 0;
  const pos = p * (sortedAsc.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const loVal = sortedAsc[lo] ?? 0;
  const hiVal = sortedAsc[hi] ?? loVal;
  return loVal + (hiVal - loVal) * (pos - lo);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function resolveInput<TIn, TOut>(def: LogicBenchDefinition<TIn, TOut>): TIn {
  if (typeof def.makeInput === 'function') return def.makeInput();
  return def.input as TIn;
}

interface VariantSampleStats {
  readonly samplesUs: readonly number[];
  readonly minUs: number;
  readonly p50Us: number;
  readonly p95Us: number;
  readonly maxUs: number;
  readonly q1Us: number;
  readonly q3Us: number;
  readonly iqrUs: number;
}

function computeStats(samples: readonly number[]): VariantSampleStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const q1Us = quantile(sorted, 0.25);
  const p50Us = quantile(sorted, 0.5);
  const q3Us = quantile(sorted, 0.75);
  const p95Us = quantile(sorted, 0.95);
  return {
    samplesUs: Object.freeze([...samples]),
    minUs: sorted[0] ?? 0,
    p50Us,
    p95Us,
    maxUs: sorted[sorted.length - 1] ?? 0,
    q1Us,
    q3Us,
    iqrUs: Math.max(0, q3Us - q1Us),
  };
}

/**
 * Executes a `LogicBenchSpec` with mandatory parity verification before speedup calculation,
 * interleaved palindromic `ABBA` sampling across all variants, and normalized lifecycle metrics.
 */
export async function runLogicBench<TIn = unknown, TOut = unknown>(
  spec: LogicBenchSpec<TIn, TOut>,
  options: RunLogicBenchOptions = {},
): Promise<LogicBenchReport> {
  const def = defineLogicBench(spec);
  const cycles = clampInt(options.cycles ?? def.cycles, DEFAULT_CYCLES, 1, MAX_CYCLES);
  const warmupCycles = clampInt(
    options.warmupCycles ?? def.warmupCycles,
    DEFAULT_WARMUP_CYCLES,
    0,
    MAX_WARMUPS,
  );
  const iterationsPerSample = clampInt(
    options.iterationsPerSample ?? def.iterationsPerSample,
    DEFAULT_ITERS_PER_SAMPLE,
    1,
    MAX_ITERS,
  );
  const now = typeof options.now === 'function' ? options.now : defaultNow;
  const measureHeap =
    options.measureAlloc === false
      ? () => null
      : typeof options.measureHeapBytes === 'function'
        ? options.measureHeapBytes
        : defaultMeasureHeapBytes;

  const states = new Map<string, unknown>();
  const coldInitMsById = new Map<string, number | null>();

  try {
    // 1. Initialize variants and measure cold init time when not statically overridden.
    for (const variant of def.variants) {
      const staticCold = finiteOrNull(variant.lifecycle?.coldInitMs);
      if (typeof variant.init === 'function') {
        const t0 = now();
        const state = await variant.init();
        const t1 = now();
        states.set(variant.id, state);
        const measured = Number.isFinite(t1 - t0) && t1 - t0 >= 0 ? t1 - t0 : 0;
        coldInitMsById.set(variant.id, staticCold ?? measured);
      } else {
        states.set(variant.id, undefined);
        coldInitMsById.set(variant.id, staticCold);
      }
    }

    // 2. Mandatory parity verification against reference variant before any timing or speedups.
    const refVariant = def.variants.find((v) => v.id === def.referenceVariantId);
    if (!refVariant) {
      throw new Error(`Missing reference variant "${def.referenceVariantId}"`);
    }
    const parityCases: readonly TIn[] =
      def.parityInputs && def.parityInputs.length > 0 ? def.parityInputs : [resolveInput(def)];
    const checkedVariants: string[] = [];

    for (const parityInput of parityCases) {
      const refState = states.get(refVariant.id);
      const expected = refVariant.parityRun
        ? refVariant.parityRun(parityInput, refState)
        : refVariant.run(parityInput, refState);
      logicBenchSink = expected;
      for (const variant of def.variants) {
        if (variant.id === refVariant.id) continue;
        const vState = states.get(variant.id);
        const actual = variant.parityRun
          ? variant.parityRun(parityInput, vState)
          : variant.run(parityInput, vState);
        logicBenchSink = actual;
        const outcome = verifyLogicParity(expected, actual, def.parity);
        if (!outcome.ok) {
          throw new LogicBenchParityError(variant.id, refVariant.id, outcome.reason);
        }
      }
    }
    for (const variant of def.variants) {
      if (variant.id !== refVariant.id) checkedVariants.push(variant.id);
    }

    // 3. Interleaved palindromic ABBA warmup + timed rounds.
    const benchInput = resolveInput(def);
    const n = def.variants.length;
    const abbaOrder: number[] = [];
    for (let i = 0; i < n; i++) abbaOrder.push(i);
    for (let i = n - 1; i >= 0; i--) abbaOrder.push(i);

    for (let w = 0; w < warmupCycles; w++) {
      for (const idx of abbaOrder) {
        const variant = def.variants[idx];
        if (!variant) continue;
        const state = states.get(variant.id);
        for (let iter = 0; iter < iterationsPerSample; iter++) {
          logicBenchSink = variant.run(benchInput, state);
        }
      }
    }

    const samplesById = new Map<string, number[]>(def.variants.map((v) => [v.id, []]));
    for (let c = 0; c < cycles; c++) {
      for (const idx of abbaOrder) {
        const variant = def.variants[idx];
        if (!variant) continue;
        const state = states.get(variant.id);
        const t0 = now();
        for (let iter = 0; iter < iterationsPerSample; iter++) {
          logicBenchSink = variant.run(benchInput, state);
        }
        const t1 = now();
        const elapsedMs = Number.isFinite(t1 - t0) && t1 - t0 >= 0 ? t1 - t0 : 0;
        const usPerCall = (elapsedMs * 1000) / iterationsPerSample;
        samplesById.get(variant.id)?.push(usPerCall);
      }
    }

    // 4. Optional heap allocation probe per variant.
    const allocById = new Map<string, number | null>();
    const allocIters = Math.min(1_000, Math.max(10, iterationsPerSample));
    for (const variant of def.variants) {
      const state = states.get(variant.id);
      const before = measureHeap();
      if (before === null) {
        allocById.set(variant.id, null);
        continue;
      }
      for (let iter = 0; iter < allocIters; iter++) {
        logicBenchSink = variant.run(benchInput, state);
      }
      const after = measureHeap();
      if (after === null || !Number.isFinite(after - before)) {
        allocById.set(variant.id, null);
      } else {
        allocById.set(variant.id, Math.max(0, after - before) / allocIters);
      }
    }

    // 5. Compute quantile statistics, IQR overlap, speedupX, and break-even call counts.
    const statsById = new Map<string, VariantSampleStats>();
    for (const variant of def.variants) {
      statsById.set(variant.id, computeStats(samplesById.get(variant.id) ?? []));
    }

    const refStats = statsById.get(refVariant.id) ?? computeStats([]);
    let bestVariantId = refVariant.id;
    let bestP50Us = Number.POSITIVE_INFINITY;

    const results: LogicVariantResult[] = def.variants.map((variant) => {
      const s = statsById.get(variant.id) ?? computeStats([]);
      if (s.p50Us < bestP50Us) {
        bestP50Us = s.p50Us;
        bestVariantId = variant.id;
      }
      const isRef = variant.id === refVariant.id;
      const iqrOverlap = isRef ? false : s.q1Us <= refStats.q3Us && refStats.q1Us <= s.q3Us;
      const speedupX = isRef
        ? 1
        : s.p50Us > 0
          ? refStats.p50Us / s.p50Us
          : refStats.p50Us === 0
            ? 1
            : 0;
      const coldInitMs = coldInitMsById.get(variant.id) ?? null;
      const explicitBreakEven = finiteOrNull(variant.lifecycle?.breakEvenCalls);
      let breakEvenCalls = explicitBreakEven;
      if (breakEvenCalls === null && coldInitMs !== null) {
        if (coldInitMs <= 0) {
          breakEvenCalls = 0;
        } else if (!isRef) {
          const savingsUs = refStats.p50Us - s.p50Us;
          breakEvenCalls =
            savingsUs > 0 ? Math.max(1, Math.ceil((coldInitMs * 1000) / savingsUs - 1e-9)) : null;
        }
      }

      return Object.freeze({
        id: variant.id,
        kind: variant.kind,
        label:
          typeof variant.label === 'string' && variant.label.trim()
            ? variant.label.trim()
            : variant.id,
        parityPassed: true,
        samplesUs: s.samplesUs,
        minUs: s.minUs,
        p50Us: s.p50Us,
        p95Us: s.p95Us,
        maxUs: s.maxUs,
        iqr: Object.freeze({
          q1Us: s.q1Us,
          q3Us: s.q3Us,
          iqrUs: s.iqrUs,
        }),
        iqrOverlap,
        speedupX,
        allocBytesPerCall: allocById.get(variant.id) ?? null,
        lifecycle: Object.freeze({
          wireBytesGz: finiteOrNull(variant.lifecycle?.wireBytesGz),
          coldInitMs,
          linearMemPages: finiteOrNull(variant.lifecycle?.linearMemPages),
          breakEvenCalls,
        }),
      });
    });

    if (logicBenchSink === Symbol.for('never')) return undefined as never;

    return Object.freeze({
      v: 1,
      id: def.id,
      domain: def.domain,
      label: def.label,
      referenceVariantId: def.referenceVariantId,
      parity: Object.freeze({
        mode: def.parity.mode,
        passed: true,
        checkedVariants: Object.freeze(checkedVariants),
        caseCount: parityCases.length,
      }),
      schedule: Object.freeze({
        pattern: 'ABBA',
        cycles,
        warmupCycles,
        iterationsPerSample,
        samplesPerVariant: cycles * 2,
      }),
      variants: Object.freeze(results),
      bestVariantId,
    });
  } finally {
    for (const variant of def.variants) {
      if (typeof variant.teardown === 'function' && states.has(variant.id)) {
        try {
          await variant.teardown(states.get(variant.id));
        } catch {
          // Best-effort teardown so earlier errors surface cleanly.
        }
      }
    }
  }
}

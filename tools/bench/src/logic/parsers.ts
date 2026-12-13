import {
  assertPlainSafeRecord,
  type LogicLifecycleMeta,
  type LogicTaskResult,
  round3,
} from './types.ts';

interface SuiteParseContext {
  readonly suiteId: string;
  readonly packageId: string;
  readonly packageName: string;
}

const STANDALONE_VARIANT_MAP: ReadonlyMap<string, string> = new Map([
  ['ts', 'pure-ts'],
  ['pure-ts', 'pure-ts'],
  ['pure ts', 'pure-ts'],
  ['js', 'pure-ts'],
  ['algo-ts', 'algo-ts'],
  ['algov2', 'algo-ts'],
  ['wasm', 'wasm'],
  ['wasm-scalar', 'wasm-scalar'],
  ['wasm scalar', 'wasm-scalar'],
  ['wasmscalar', 'wasm-scalar'],
  ['wasm-batch', 'wasm-batch'],
  ['wasm batch', 'wasm-batch'],
  ['wasmbatch', 'wasm-batch'],
  ['wasm-v128-simd', 'wasm-v128-simd'],
  ['wasm v128 simd', 'wasm-v128-simd'],
  ['wasm-simd', 'wasm-v128-simd'],
  ['wasmsimd', 'wasm-v128-simd'],
  ['detmath', 'detmath'],
  ['math', 'math-ref'],
  ['default', 'default'],
]);

const TRAILING_VARIANT_RULES: readonly { readonly re: RegExp; readonly variant: string }[] = [
  { re: /\s*\((?:pure-ts|pure ts|ts|js)\)\s*$/i, variant: 'pure-ts' },
  { re: /\s*\((?:wasm-v128-simd|wasm simd|simd)\)\s*$/i, variant: 'wasm-v128-simd' },
  { re: /\s*\((?:wasm-batch|wasm batch)\)\s*$/i, variant: 'wasm-batch' },
  { re: /\s*\((?:wasm-scalar|wasm scalar)\)\s*$/i, variant: 'wasm-scalar' },
  { re: /\s*\(wasm\)\s*$/i, variant: 'wasm' },
  { re: /\s*\(algo-ts\)\s*$/i, variant: 'algo-ts' },
  { re: /\s+(?:wasm-v128-simd)\s*$/i, variant: 'wasm-v128-simd' },
  { re: /\s+(?:wasm-batch)\s*$/i, variant: 'wasm-batch' },
  { re: /\s+(?:wasm-scalar)\s*$/i, variant: 'wasm-scalar' },
  { re: /\s+(?:pure-ts|pure ts)\s*$/i, variant: 'pure-ts' },
  { re: /\s+(?:algo-ts)\s*$/i, variant: 'algo-ts' },
  { re: /\s+wasm\s*$/i, variant: 'wasm' },
];

const PREFIX_VARIANT_RULES: readonly { readonly re: RegExp; readonly variant: string }[] = [
  { re: /^(?:js|pure-ts|ts)-(.+)$/i, variant: 'pure-ts' },
  { re: /^wasm-(.+)$/i, variant: 'wasm' },
];

function cleanGroupTitle(groupName: string): string {
  return groupName
    .replace(/^(?:node|chromium):\s+/i, '')
    .replace(/\s*\((?:ts|pure-ts|pure ts|js)\s+vs\s+[^)]+\)\s*$/i, '')
    .trim();
}

/** Extracts normalized `{ benchmark, variant }` pair from task & group titles. */
export function extractVariantAndBenchmark(
  rawTaskName: string,
  groupName: string,
): { readonly benchmark: string; readonly variant: string } {
  const trimmedTask = rawTaskName.trim();
  const exactVariant = STANDALONE_VARIANT_MAP.get(trimmedTask.toLowerCase());
  if (exactVariant) {
    const cleanGroup = cleanGroupTitle(groupName);
    return {
      benchmark: cleanGroup || trimmedTask,
      variant: exactVariant,
    };
  }

  for (const rule of TRAILING_VARIANT_RULES) {
    if (rule.re.test(trimmedTask)) {
      const stripped = trimmedTask.replace(rule.re, '').trim();
      return {
        benchmark: stripped || cleanGroupTitle(groupName) || trimmedTask,
        variant: rule.variant,
      };
    }
  }

  for (const rule of PREFIX_VARIANT_RULES) {
    const match = rule.re.exec(trimmedTask);
    if (match?.[1]) {
      return {
        benchmark: match[1].trim(),
        variant: rule.variant,
      };
    }
  }

  return {
    benchmark: trimmedTask,
    variant: 'pure-ts',
  };
}

/** Matches requested `--variants` tokens with canonical ts/wasm family aliasing. */
export function matchesVariantFilter(
  variant: string,
  requestedVariants: readonly string[],
): boolean {
  if (requestedVariants.length === 0) return true;
  const v = variant.toLowerCase();
  for (const req of requestedVariants) {
    if (v === req) return true;
    if ((req === 'ts' || req === 'pure-ts') && (v === 'ts' || v === 'pure-ts')) {
      return true;
    }
    if (req === 'wasm' && v.startsWith('wasm')) {
      return true;
    }
  }
  return false;
}

function nonNegFinite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function makeTaskId(
  suiteId: string,
  benchmark: string,
  variant: string,
  usedIds: Set<string>,
): string {
  const base = `${suiteId}::${benchmark}::${variant}`;
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  let idx = 2;
  while (usedIds.has(`${base}#${idx}`)) idx += 1;
  const unique = `${base}#${idx}`;
  usedIds.add(unique);
  return unique;
}

function parseOptionalLifecycle(raw: unknown): LogicLifecycleMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = assertPlainSafeRecord(raw, 'lifecycle');
  const wireBytesGz =
    typeof rec.wireBytesGz === 'number' && Number.isFinite(rec.wireBytesGz)
      ? Math.max(0, Math.round(rec.wireBytesGz))
      : undefined;
  const coldInitMs =
    typeof rec.coldInitMs === 'number' && Number.isFinite(rec.coldInitMs)
      ? round3(Math.max(0, rec.coldInitMs))
      : undefined;
  const linearMemPages =
    typeof rec.linearMemPages === 'number' && Number.isFinite(rec.linearMemPages)
      ? Math.max(0, Math.round(rec.linearMemPages))
      : undefined;
  const breakEvenCalls =
    typeof rec.breakEvenCalls === 'number' && Number.isFinite(rec.breakEvenCalls)
      ? Math.max(0, Math.round(rec.breakEvenCalls))
      : undefined;
  const heapDeltaBytesPerOp =
    typeof rec.heapDeltaBytesPerOp === 'number' && Number.isFinite(rec.heapDeltaBytesPerOp)
      ? round3(rec.heapDeltaBytesPerOp)
      : undefined;
  if (
    wireBytesGz === undefined &&
    coldInitMs === undefined &&
    linearMemPages === undefined &&
    breakEvenCalls === undefined &&
    heapDeltaBytesPerOp === undefined
  ) {
    return undefined;
  }
  return {
    ...(wireBytesGz !== undefined ? { wireBytesGz } : {}),
    ...(coldInitMs !== undefined ? { coldInitMs } : {}),
    ...(linearMemPages !== undefined ? { linearMemPages } : {}),
    ...(breakEvenCalls !== undefined ? { breakEvenCalls } : {}),
    ...(heapDeltaBytesPerOp !== undefined ? { heapDeltaBytesPerOp } : {}),
  };
}

/** Parses Vitest `--reporter=json` output into normalized `LogicTaskResult` records. */
export function parseVitestBenchJson(
  raw: unknown,
  ctx: SuiteParseContext,
): { readonly tasks: readonly LogicTaskResult[]; readonly parityFailures: number } {
  const root = assertPlainSafeRecord(raw, `${ctx.suiteId} vitest json`);
  const testResults = Array.isArray(root.testResults) ? root.testResults : [];
  const tasks: LogicTaskResult[] = [];
  const usedIds = new Set<string>();
  let parityFailures = 0;

  for (const rawSuite of testResults) {
    if (!rawSuite || typeof rawSuite !== 'object' || Array.isArray(rawSuite)) continue;
    const suiteRec = assertPlainSafeRecord(rawSuite, 'testResult');
    const assertions = Array.isArray(suiteRec.assertionResults) ? suiteRec.assertionResults : [];

    for (const rawAr of assertions) {
      if (!rawAr || typeof rawAr !== 'object' || Array.isArray(rawAr)) continue;
      const ar = assertPlainSafeRecord(rawAr, 'assertionResult');
      const status = typeof ar.status === 'string' ? ar.status : 'passed';
      const testPassed = status !== 'failed';
      if (!testPassed) parityFailures += 1;

      const fullName =
        typeof ar.fullName === 'string' && ar.fullName.trim()
          ? ar.fullName.trim()
          : typeof ar.title === 'string'
            ? ar.title.trim()
            : ctx.suiteId;

      const benchGroups = Array.isArray(ar.benchmarks) ? ar.benchmarks : [];
      for (const rawBenchGroup of benchGroups) {
        if (!rawBenchGroup || typeof rawBenchGroup !== 'object' || Array.isArray(rawBenchGroup)) {
          continue;
        }
        const benchGroup = assertPlainSafeRecord(rawBenchGroup, 'benchmarkGroup');
        const groupName =
          typeof benchGroup.name === 'string' && benchGroup.name.trim()
            ? benchGroup.name.trim()
            : fullName;
        const rawTasks = Array.isArray(benchGroup.tasks) ? benchGroup.tasks : [];

        for (const rawTask of rawTasks) {
          if (!rawTask || typeof rawTask !== 'object' || Array.isArray(rawTask)) continue;
          const task = assertPlainSafeRecord(rawTask, 'benchTask');
          const rawName = typeof task.name === 'string' ? task.name.trim() : '';
          if (!rawName || !task.latency || typeof task.latency !== 'object') continue;
          const lat = assertPlainSafeRecord(task.latency, 'latency');
          const tp =
            task.throughput &&
            typeof task.throughput === 'object' &&
            !Array.isArray(task.throughput)
              ? assertPlainSafeRecord(task.throughput, 'throughput')
              : {};

          const p50Ms = nonNegFinite(lat.p50, nonNegFinite(lat.mean, 0));
          const p75Ms = nonNegFinite(lat.p75, p50Ms);
          const p99Ms = nonNegFinite(lat.p99, p75Ms);
          const minMs = nonNegFinite(lat.min, p50Ms);
          const meanMs = nonNegFinite(lat.mean, p50Ms);
          const madMs = nonNegFinite(lat.mad, Math.max(0, p75Ms - p50Ms));

          const p95Ms =
            typeof lat.p95 === 'number' && Number.isFinite(lat.p95) && lat.p95 >= 0
              ? lat.p95
              : Math.min(p99Ms, Math.max(p75Ms, p75Ms + ((95 - 75) / (99 - 75)) * (p99Ms - p75Ms)));
          const iqrLoMs =
            typeof lat.p25 === 'number' && Number.isFinite(lat.p25) && lat.p25 >= 0
              ? lat.p25
              : Math.min(p50Ms, Math.max(minMs, p50Ms - madMs));

          const p50Us = round3(p50Ms * 1000);
          const { benchmark, variant } = extractVariantAndBenchmark(rawName, groupName);
          tasks.push({
            id: makeTaskId(ctx.suiteId, benchmark, variant, usedIds),
            suiteId: ctx.suiteId,
            packageId: ctx.packageId,
            packageName: ctx.packageName,
            group: groupName,
            benchmark,
            rawName,
            variant,
            sourceFormat: 'vitest-json',
            p50Us,
            p95Us: round3(Math.max(p50Ms, p95Ms) * 1000),
            meanUs: round3(meanMs * 1000),
            iqrLoUs: round3(Math.min(p50Us, iqrLoMs * 1000)),
            iqrHiUs: round3(Math.max(p50Us, p75Ms * 1000)),
            opsPerSec: round3(nonNegFinite(tp.mean, p50Ms > 0 ? 1000 / p50Ms : 0)),
            samplesCount: Math.max(1, Math.round(nonNegFinite(lat.samplesCount, 1))),
            parityOk: testPassed,
          });
        }
      }
    }
  }

  return { tasks, parityFailures };
}

function readStringCandidate(rec: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = Object.hasOwn(rec, key) ? rec[key] : undefined;
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function tryParsePerfkitJsonLine(
  line: string,
  ctx: SuiteParseContext,
  usedIds: Set<string>,
  out: LogicTaskResult[],
): boolean {
  const payloadText = line.startsWith('LOGIC_BENCH_JSON:')
    ? line.slice('LOGIC_BENCH_JSON:'.length).trim()
    : line;
  if (!payloadText.startsWith('{') || !payloadText.endsWith('}')) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const rec = assertPlainSafeRecord(parsed, 'logicBenchReport');
  const rawVariants = Array.isArray(rec.variants) ? rec.variants : null;
  if (!rawVariants) return false;

  const benchName = readStringCandidate(rec, ['label', 'name', 'id']) ?? ctx.suiteId;
  const lifecycle = parseOptionalLifecycle(rec.lifecycle);
  const topParityOk =
    rec.parity && typeof rec.parity === 'object' && !Array.isArray(rec.parity)
      ? assertPlainSafeRecord(rec.parity, 'parity').passed !== false
      : true;

  for (const item of rawVariants) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const vRec = assertPlainSafeRecord(item, 'logicBenchVariant');
    if (typeof vRec.p50Us !== 'number' || !Number.isFinite(vRec.p50Us)) continue;
    const rawVariant = readStringCandidate(vRec, ['kind', 'variant', 'id', 'name']) ?? 'pure-ts';
    const variant =
      STANDALONE_VARIANT_MAP.get(rawVariant.toLowerCase()) ?? rawVariant.toLowerCase();
    const p50Us = round3(Math.max(0, vRec.p50Us));
    const p95Us = round3(Math.max(p50Us, nonNegFinite(vRec.p95Us, p50Us)));
    const meanUs = round3(nonNegFinite(vRec.meanUs, p50Us));

    const nestedIqr =
      vRec.iqr && typeof vRec.iqr === 'object' && !Array.isArray(vRec.iqr)
        ? assertPlainSafeRecord(vRec.iqr, 'variant.iqr')
        : null;
    const rawIqrLo = nestedIqr ? nestedIqr.q1Us : vRec.iqrLoUs;
    const rawIqrHi = nestedIqr ? nestedIqr.q3Us : vRec.iqrHiUs;
    const iqrLoUs = round3(Math.min(p50Us, nonNegFinite(rawIqrLo, p50Us)));
    const iqrHiUs = round3(Math.max(p50Us, nonNegFinite(rawIqrHi, p50Us)));
    const parityOk = topParityOk && vRec.parityOk !== false && vRec.parityPassed !== false;

    const baseLifecycle = parseOptionalLifecycle(vRec.lifecycle) ?? lifecycle;
    const heapDelta =
      typeof vRec.allocBytesPerCall === 'number' && Number.isFinite(vRec.allocBytesPerCall)
        ? round3(vRec.allocBytesPerCall)
        : undefined;
    const varLifecycle =
      baseLifecycle || heapDelta !== undefined
        ? {
            ...baseLifecycle,
            ...(heapDelta !== undefined ? { heapDeltaBytesPerOp: heapDelta } : {}),
          }
        : undefined;

    const samplesCountRaw =
      Array.isArray(vRec.samplesUs) && vRec.samplesUs.length > 0
        ? vRec.samplesUs.length
        : nonNegFinite(vRec.samplesCount, 1);

    out.push({
      id: makeTaskId(ctx.suiteId, benchName, variant, usedIds),
      suiteId: ctx.suiteId,
      packageId: ctx.packageId,
      packageName: ctx.packageName,
      group: benchName,
      benchmark: benchName,
      rawName: `${benchName} (${variant})`,
      variant,
      sourceFormat: 'logic-bench-report',
      p50Us,
      p95Us,
      meanUs,
      iqrLoUs,
      iqrHiUs,
      opsPerSec: round3(p50Us > 0 ? 1_000_000 / p50Us : 0),
      samplesCount: Math.max(1, Math.round(samplesCountRaw)),
      parityOk,
      ...(varLifecycle ? { lifecycle: varLifecycle } : {}),
    });
  }
  return out.length > 0;
}

const SIM_SCENARIO_RE = /^===\s*sim-tick.*?scenario=(\S+)/;
const SIM_TIMING_RE = /^\s*(Pure TS|WASM)\s*:\s*p50=([\d.]+)\s*us\b.*?p95=([\d.]+)\s*us\b/i;
const SCRIPT_NS_RE = /^(.+?)\s{2,}([\d.]+)\s+ns\/call\b/;
const SCRIPT_MS_RATE_RE = /^(.+?)\s{2,}([\d.]+)\s+M\/s\b/;
const SCRIPT_US_RE = /^(.+?)\s{2,}([\d.]+)\s+us\/(?:op|call)\b/;

/**
 * Extracts normalized task metrics from suite stdout:
 * - Wave 43-A1 (`@arcward/perfkit`) `LogicBenchReport` JSON lines
 * - `sim-tick.bench.ts` scenario summary tables (`Pure TS` vs `WASM`)
 * - Standalone Node bench scripts (`noise.bench.ts` `ns/call`, `rng.bench.ts` `M/s`)
 */
export function parseSuiteStdout(
  stdout: string,
  ctx: SuiteParseContext,
): readonly LogicTaskResult[] {
  const out: LogicTaskResult[] = [];
  const usedIds = new Set<string>();
  let currentSimScenario: string | null = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (tryParsePerfkitJsonLine(line, ctx, usedIds, out)) continue;

    const simHeader = SIM_SCENARIO_RE.exec(line);
    if (simHeader) {
      currentSimScenario = simHeader[1] ?? 'sim-tick';
      continue;
    }

    if (currentSimScenario) {
      const simTiming = SIM_TIMING_RE.exec(line);
      if (simTiming) {
        const variant = simTiming[1]?.toLowerCase() === 'wasm' ? 'wasm' : 'pure-ts';
        const p50Us = round3(Number(simTiming[2]));
        const p95Us = round3(Number(simTiming[3]));
        const benchmark = `sim-tick:${currentSimScenario}`;
        out.push({
          id: makeTaskId(ctx.suiteId, benchmark, variant, usedIds),
          suiteId: ctx.suiteId,
          packageId: ctx.packageId,
          packageName: ctx.packageName,
          group: 'sim-tick',
          benchmark,
          rawName: `${benchmark} (${variant})`,
          variant,
          sourceFormat: 'sim-tick-stdout',
          p50Us,
          p95Us,
          meanUs: p50Us,
          iqrLoUs: p50Us,
          iqrHiUs: p95Us,
          opsPerSec: round3(p50Us > 0 ? 1_000_000 / p50Us : 0),
          samplesCount: 120,
          parityOk: true,
        });
        continue;
      }
    }

    const nsMatch = SCRIPT_NS_RE.exec(rawLine);
    if (nsMatch) {
      const label = (nsMatch[1] ?? '').trim();
      const nsVal = Number(nsMatch[2]);
      if (label && Number.isFinite(nsVal) && nsVal >= 0) {
        const p50Us = round3(nsVal / 1000);
        const { benchmark, variant } = extractVariantAndBenchmark(label, ctx.packageName);
        out.push({
          id: makeTaskId(ctx.suiteId, benchmark, variant, usedIds),
          suiteId: ctx.suiteId,
          packageId: ctx.packageId,
          packageName: ctx.packageName,
          group: ctx.packageName,
          benchmark,
          rawName: label,
          variant,
          sourceFormat: 'node-script-stdout',
          p50Us,
          p95Us: p50Us,
          meanUs: p50Us,
          iqrLoUs: p50Us,
          iqrHiUs: p50Us,
          opsPerSec: round3(nsVal > 0 ? 1_000_000_000 / nsVal : 0),
          samplesCount: 5,
          parityOk: true,
        });
        continue;
      }
    }

    const rateMatch = SCRIPT_MS_RATE_RE.exec(rawLine);
    if (rateMatch) {
      const label = (rateMatch[1] ?? '').trim();
      const mPerSec = Number(rateMatch[2]);
      if (label && Number.isFinite(mPerSec) && mPerSec > 0) {
        const p50Us = round3(1 / mPerSec);
        const { benchmark, variant } = extractVariantAndBenchmark(label, ctx.packageName);
        out.push({
          id: makeTaskId(ctx.suiteId, benchmark, variant, usedIds),
          suiteId: ctx.suiteId,
          packageId: ctx.packageId,
          packageName: ctx.packageName,
          group: ctx.packageName,
          benchmark,
          rawName: label,
          variant,
          sourceFormat: 'node-script-stdout',
          p50Us,
          p95Us: p50Us,
          meanUs: p50Us,
          iqrLoUs: p50Us,
          iqrHiUs: p50Us,
          opsPerSec: round3(mPerSec * 1_000_000),
          samplesCount: 5,
          parityOk: true,
        });
        continue;
      }
    }

    const usMatch = SCRIPT_US_RE.exec(rawLine);
    if (usMatch) {
      const label = (usMatch[1] ?? '').trim();
      const usVal = Number(usMatch[2]);
      if (label && Number.isFinite(usVal) && usVal >= 0) {
        const p50Us = round3(usVal);
        const { benchmark, variant } = extractVariantAndBenchmark(label, ctx.packageName);
        out.push({
          id: makeTaskId(ctx.suiteId, benchmark, variant, usedIds),
          suiteId: ctx.suiteId,
          packageId: ctx.packageId,
          packageName: ctx.packageName,
          group: ctx.packageName,
          benchmark,
          rawName: label,
          variant,
          sourceFormat: 'node-script-stdout',
          p50Us,
          p95Us: p50Us,
          meanUs: p50Us,
          iqrLoUs: p50Us,
          iqrHiUs: p50Us,
          opsPerSec: round3(usVal > 0 ? 1_000_000 / usVal : 0),
          samplesCount: 5,
          parityOk: true,
        });
      }
    }
  }

  return out;
}

/** Merges Vitest JSON tasks and stdout tasks, preferring structured `logic-bench-report` entries. */
export function mergeSuiteTasks(
  vitestTasks: readonly LogicTaskResult[],
  stdoutTasks: readonly LogicTaskResult[],
): readonly LogicTaskResult[] {
  const byKey = new Map<string, LogicTaskResult>();
  for (const t of vitestTasks) {
    byKey.set(t.id, t);
  }
  for (const t of stdoutTasks) {
    const existing = byKey.get(t.id);
    if (!existing || t.sourceFormat === 'logic-bench-report') {
      byKey.set(t.id, t);
    }
  }
  return [...byKey.values()];
}

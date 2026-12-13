# 2026-12-13 — Wave 43-A2: Unified `pnpm bench:logic` Cross-Subsystem Runner & Live `public-export` Ingestion (`#5854`)

## What Was Built

1. **Cross-Subsystem Logic Benchmark Runner (`tools/bench/src/logic/`)**
   - `types.ts`: Normalized `LogicLedgerReport` (`v: 1`), `LogicTaskResult`, `LogicVariantComparison`, `LogicSuiteOutcome`, `LogicSubsystemSummary`, `LogicBaselineCompareResult`, and prototype-pollution guards (`assertPlainSafeRecord`, `FORBIDDEN_KEYS`).
   - `discover.ts`: Discovers all Node-runnable `*.bench.ts` suites across `packages/*` and `apps/*` (`32` suites across `18` packages on current `main`, excluding `*.bench.browser.ts`), classifies `vitest-bench` vs standalone `node-script`, detects `--experimental-vm-modules` needs, and supports `--filter` (comma-separated substrings or `*` globs) and `--variants`.
   - `parsers.ts`: Unifies variant normalization (`pure-ts`, `algo-ts`, `wasm-scalar`, `wasm-batch`, `wasm-v128-simd`, `wasm`, `math-ref`, `detmath`), Vitest `--reporter=json` task parsing (`p50Us`, `p95Us`, `iqrLoUs`, `iqrHiUs`, parity assertions), `#5853` `@arcward/perfkit` `LogicBenchReport` stdout JSON parsing (`iqr.{q1Us,q3Us}`, `parityPassed`, `allocBytesPerCall`, `lifecycle`), `sim-tick` scenario summary parsing, and standalone script stdout parsing (`ns/call`, `M/s`, `us/op`).
   - `compare.ts`: Computes A/B variant comparisons (`WASM_WINS`, `TS_WINS`, `TIE_OVERLAP`, `PARITY_FAIL`), descending `p50Us` bottleneck rankings, representative per-package summaries, `LogicLedgerReport` validation, and `--compare` regression gating (flags regressions only when `deltaPct > maxRegressionPct` (default `5%`) AND IQRs are non-overlapping, or when variant parity fails).
   - `format.ts`, `runner.ts`, `cli.ts`: Isolated child execution (`ARCWARD_NODE_ONLY=1`, bounded timeouts, clean temp output cleanup), ASCII scoreboards, `--json <out>`, `--compare <baseline.json>`, `--variants`, `--filter`, `--list`, and `bench:logic` script in `tools/bench/package.json` (zero new dependencies).

2. **Live `logic-ledger.json` Ingestion in `tools/bench/src/public-export/`**
   - `logic-ledger.ts`: Validates and extracts per-subsystem `benchmarkLabel`, `pureTsUs`, and `wasmUs` from a `LogicLedgerReport` (`docs/perf/logic-ledger.json` by default when present, or `--logic-ledger <path>` / `options.logicLedgerPath` / `options.logicLedger`), falling back cleanly to static `SUBSYSTEM_CATALOG` entries whenever absent or partially filtered.
   - Wired into `inventory.ts` (`buildSubsystemScorecard` recomputing `speedupX` and `breakEven.amortizeCalls` from live timings), `build.ts`, and `cli.ts` (`--logic-ledger <path>`). Checked-in `docs/perf/public-benchmarks-snapshot.json` left untouched while `#5839` holds it.

## Measurements & Verification

- `bench:logic -- --list` discovered **`32` suites across `18` packages** (`apps/collector`, `apps/web`, and `16` `packages/*` suites).
- Targeted live smoke on `detmath/src/wasm-compare` (`suites=1/1 passed`, `tasks=23`, `pairs=15`):
  - Top pure-TS bottlenecks: `pow` (`1.05 ms` -> `wasm-batch` `86.19 us`, **`12.21x` `WASM_WINS`**), `tan` (`971.17 us` -> `31.92 us`, **`30.43x` `WASM_WINS`**), `cos` (`692.79 us` -> `26.58 us`, **`26.06x` `WASM_WINS`**), `sin` (`582.88 us` -> `27.00 us`, **`21.59x` `WASM_WINS`**), `fbm8` (`294.25 us` -> `229.04 us`, `1.28x` `TIE_OVERLAP`).
- While verifying existing suite execution across `main`, observed `packages/sim/src/sim-tick.bench.ts:260` failing on `expect(systems).toHaveLength(23)` (now `24` systems); filed unassigned `found` issue `#5865`.
- `@arcward/tool-bench` checks: `tsc --noEmit`, `biome check .`, and `vitest run` unit suites (including `tools/bench/src/logic/logic.test.ts` and `tools/bench/src/public-export/public-export.test.ts`) pass cleanly with zero new third-party dependencies.

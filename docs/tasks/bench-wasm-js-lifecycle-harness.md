---
id: bench-wasm-js-lifecycle-harness
title: "Upgrade tools/bench with full-lifecycle JS/TS vs WASM profiler, N_amortize break-even, memory residency & Commit Perf Ledger schema"
milestone: M4
wave: 38
package: tools/bench
owns:
  - tools/bench/src/lifecycle/**
  - tools/bench/src/auto-research/wat-vs-ts.ts
  - tools/bench/src/auto-research/dashboard.ts
  - tools/bench/src/auto-research/auto-research.test.ts
  - tools/bench/src/ledger/schema.ts
  - tools/bench/src/ledger/ledger.test.ts
  - tools/bench/src/args.ts
  - tools/bench/src/cli.ts
  - tools/bench/src/index.ts
depends_on: []
critical_path: true
size: M
design:
  - 08-performance-and-observability.md
  - 64-perf-dashboard-and-hill-climbing.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Turn `docs/design/70-llm-wasm-decision-framework.md` into an executable, machine-readable CLI tool (`pnpm bench --lifecycle`) inside `@arcward/tool-bench` so any human or LLM agent can objectively decide when pure JS/TS wins vs. when WebAssembly pays off. Benchmark pure JS/TS baselines FIRST (including JS ESM parse/compile via `vm.SourceTextModule` and gzipped wire bytes), then measure every `.wasm` module's binary sections (defined/imported `initialPages`/`maxPages`, unbounded flags, SIMD, `memory.grow`), cold decode/compile/instantiate latency across fresh V8 isolates, bundler duplication factor in `apps/web/dist/assets/*.js`, multi-worker linear RAM residency (`threads * pages * 64 KiB`), and amortized break-even call count (`N_amortize`), emitting strict 4-verdict JSON (`WAT_KEEP`, `WAT_CONSOLIDATE_SHARED_MODULE`, `ALGO_TS_FIRST`, `JS_WINS_REVERT`) and persisting lifecycle fields into the Commit Performance Ledger.

## Consumes

- From `tools/bench/src/auto-research/hillclimb.ts`: `buildInterleavedSchedule`, `summarizeSamples`, `evaluateHillClimbGate`.
- From `tools/bench/src/discover.ts`: `REPO_ROOT`.
- From `tools/bench/src/ledger/`: `PerfLedgerEntry`, `validateLedgerEntry`, `appendLedgerEntry`.
- Node built-ins only (`node:fs`, `node:path`, `node:zlib`, `node:crypto`, `node:child_process`, `node:vm`) — Layer 8 zero `@arcward/*` workspace imports.

## Produces

- `tools/bench/src/lifecycle/wasm-sections.ts` & `wasm-sections.test.ts`: pure-TS LEB128 section parser returning `rawBytes`, `gzip9Bytes`, `base64Bytes`, `sha256`, `definedMemories`, `importedMemories`, `unboundedMemory`, `imports`, `exports`, `codeSectionBytes`, `dataBytesTotal`.
- `tools/bench/src/lifecycle/scanner.ts` & `scanner.test.ts`: repository-wide scanner classifying all `.wasm` modules by residency class (`eager-boot-resident`, `lazy-resident`, `lazy-module-per-voice-instance`, `ephemeral/disposable`, `tree-shaken-unused`, `demo-only`), optional `apps/web/dist` SHA-256 + sourcemap duplication factor, desktop (`4x worldgen`) vs. mobile (`1x worldgen`) resident linear MiB, and cold V8 decode/compile/instantiate + `vm.SourceTextModule` JS ESM parse profiler.
- `tools/bench/src/lifecycle/amortize.ts` & `amortize.test.ts`: `computeLifecycleAmortization(...)` computing `nAmortize`, `breakEvenSeconds`, `ramToCodeRatio`, `savedMsPerMiBResident`, and the 4-verdict classifier (`WAT_KEEP`, `WAT_CONSOLIDATE_SHARED_MODULE`, `ALGO_TS_FIRST`, `JS_WINS_REVERT`) with explicit `determinismGate` support.
- Updated `tools/bench/src/auto-research/wat-vs-ts.ts` & `dashboard.ts`: integrates lifecycle metrics, residency MiB, `N_amortize`, and pure-JS/TS-first decision tables into reports and the self-contained HTML dashboard (strictly using safe DOM APIs, zero HTML injection sinks).
- Updated `tools/bench/src/ledger/schema.ts`: additive optional `lifecycle` fields (`wasmCount`, `wasmResidentDesktopMiB`, `wasmResidentMobileMiB`, `wasmColdCompileMs`, `wasmDistDuplicationFactor`, `jsDistParseMs`, `benchCoverageWorkspaces`) preserving full backward compatibility with existing `v: 1` ledger entries.
- Updated `tools/bench/src/args.ts`, `cli.ts`, `index.ts`: adds `pnpm bench --lifecycle [--json] [--dist <dir>] [--cold-runs <n>]` without breaking existing CLI flags.

## Steps

1. Write unit tests first for `wasm-sections.ts` (valid/invalid WASM headers, bounded vs. unbounded memories, imported sibling memory without double-counting, data segments) and `amortize.ts` (`N_amortize` edge cases, negative savings -> `JS_WINS_REVERT`, fragmented multi-kernel -> `WAT_CONSOLIDATE_SHARED_MODULE`, `0-ULP` determinism gate -> `WAT_KEEP`).
2. Implement `tools/bench/src/lifecycle/{wasm-sections,scanner,amortize}.ts` using Layer 8 Node built-ins only and zero raw `performance.now()` (use `process.hrtime.bigint()`).
3. Upgrade `wat-vs-ts.ts` and `dashboard.ts` to surface pure-JS/TS baseline vs. WASM lifecycle verdicts, `N_amortize`, and thread-residency MiB.
4. Add backward-compatible optional lifecycle summary fields to `tools/bench/src/ledger/schema.ts` and update `ledger.test.ts`.
5. Wire `--lifecycle` into `args.ts`, `cli.ts`, and `index.ts`; run `pnpm bench --lifecycle --json` against the live repo and verify output matches the `2026-12-13` empirical audit within measurement noise.
6. Run `pnpm --filter @arcward/tool-bench test`, `biome check`, `tsc --noEmit`, and full `pnpm check --strict` before marking ready.

## Definition of done

- `pnpm bench --lifecycle --json` executes cleanly in `< 10 s` (Node-only, zero Chromium required) and emits valid structured JSON covering all `.wasm` binaries, JS dist parse metrics (when `apps/web/dist` is present), per-package residency MiB, and 4-verdict classifications.
- Existing `v: 1` Commit Performance Ledger entries continue to validate cleanly alongside new lifecycle-enriched entries.
- All unit tests in `tools/bench/src/` pass with zero skipped assertions and zero raw `performance.now()`.
- `docs/log/YYYY-MM-DD-bench-wasm-js-lifecycle-harness.md` records measured CLI runtime and verified JSON summary against the `2026-12-13` baseline (`176` `.wasm`, `126.19 MiB` desktop, `9.70 ms` cold WASM, `246.5 ms` JS parse).

## Out of scope

- Modifying `.wat`/`.wasm` kernels inside `packages/*` (owned by `perf-wasm-residency-and-consolidation`).
- Adding package-specific `.bench.ts` suites inside `packages/*` or `apps/*` (owned by the sibling Wave 38 tasks).
- Modifying `packages/core` or `tools/check/src/wasm-budget.ts`.

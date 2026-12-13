---
id: bench-public-ledger-export
title: "Build deterministic public benchmarks snapshot covering Metal 3 GPU, full-game JS/TS vs WASM lifecycle & residency, and cold-boot trends"
milestone: M4
wave: 37
package: tools/bench
owns:
  - tools/bench/src/public-export/**
  - tools/bench/package.json
  - docs/perf/public-benchmarks-snapshot.json
depends_on: []
critical_path: false
size: M
design: [69-public-changelog-and-benchmarks.md, 64-perf-dashboard-and-hill-climbing.md, 08-performance-and-observability.md, 34-rendering-pipeline.md]
---

## Goal

Build a deterministic exporter in `tools/bench` (`pnpm --filter @arcward/tool-bench export:public`) that compiles verified repo performance data into `docs/perf/public-benchmarks-snapshot.json` (`v: 1`), covering **all aspects of Arcward's logic** — verified Apple Metal 3 GPU frame/pass trends, **all pure JS/TS subsystems alongside WASM subsystems** (cold fetch/parse/compile/instantiate cost, steady-state latency, amortized break-even `N_amortize`, `64 KiB` × thread linear memory residency, unbounded-memory count, and residency class), honest CI `.bench.*` package coverage (`4/19` today), and cold-boot bundle diet history (tracked in `#5627`, decision `docs/decisions/2026-12-13-public-changelog-and-benchmarks.md`).

> **Hold note:** Held per Paul's instruction (`2026-12-13`) pending explicit go-ahead before claiming or dispatching workers.

## Consumes

- `docs/design/69-public-changelog-and-benchmarks.md` (Section 3.1–3.3 exact `PublicBenchmarksSnapshot` `v: 1` schema, `N_amortize` and residency formulas, 19-package + `apps/web` + `apps/collector` taxonomy)
- `tools/bench/src/ledger/schema.ts`, `tools/bench/src/ledger/store.ts` (`PerfLedgerEntry`, `readLedger`, software-adapter exclusion via `isSoftwareAdapter`)
- `tools/bench/src/scoreboard.ts` (`SCOREBOARD_FRAME_BUDGET_MS`, `SCOREBOARD_PASS_BUDGETS_MS`)
- `tools/check/src/wasm-budget.ts` (reference `\0asm` binary/import parsing & `MAX_SYNC_WASM_BYTES = 4096`)
- `tools/check/src/ratchets/bundle-budget.ts` (`COLD_BOOT_BUDGET_BYTES`: `170,000 B` initial HTML+preload gz, `90,000 B` `onboarding-boot` gz)
- `docs/log/gpu/*.json` & `docs/log/gpu/*.md` (verified real Apple Metal 3 hardware captures)
- `docs/perf/2026-12-10-wat-wasm-uplift-and-marginal-kernels.md` & `docs/design/64-perf-dashboard-and-hill-climbing.md` (verified TS-vs-WASM speedup baselines)

## Produces

- `tools/bench/src/public-export/schema.ts` (`<= 600` LOC):
  - Exports `PublicBenchmarksSnapshot` (`v: 1`) TypeScript interfaces and strict `validatePublicBenchmarksSnapshot(raw)` validator (rejecting software adapters, prototype-pollution keys, NaN/Infinity, negative sizes, and missing required subsystems).
- `tools/bench/src/public-export/wasm-scan.ts` (`<= 600` LOC):
  - Pure-TS static scanner across `packages/`, `apps/`, and `demos/` inspecting every `.wasm` binary + sibling `.wat` file:
    - Exact raw bytes & `zlib.gzipSync` bytes per module and per package.
    - Pure-TS LEB128 header/import/SIMD (`v128`) inspection + `.wat` `(memory ...)` parser extracting initial `64 KiB` pages and whether a `max` page cap is present (flagging unbounded memories — `94` on `origin/main` `05526d6e8`).
    - Optional local V8 micro-probe (`--measure-compile`) measuring decode + `new WebAssembly.Module` + `WebAssembly.Instance` cold ms cleanly without mutating tracked code unless explicitly run.
- `tools/bench/src/public-export/inventory.ts` (`<= 600` LOC):
  - Scans all 19 workspace packages under `packages/` plus `apps/web` and `apps/collector`, auto-detecting `*.bench.*` suites (`4/19` packages today: `detmath`, `noise`, `rng`, `transport`).
  - Produces the **Apples-to-Apples Pure JS/TS vs. WASM Decision & Lifecycle Scorecard** entry for every single subsystem (all 12 pure JS/TS packages + `apps/web` + `apps/collector` right alongside all 7 WASM-accelerated packages + WebGPU passes), computing:
    - Wire raw & gzip bytes + reference network fetch ms (`50 Mbps` Fast Wi-Fi & `10 Mbps` 4G Mobile).
    - Cold `jsParseEvalMs` and `wasmDecodeCompileInitMs`.
    - Steady-state Pure JS/TS vs. WASM latency & speedup ratio (`null` where pure JS/TS is authoritative).
    - Amortized break-even call count `N_amortize = ceil((T_cold_wasm - T_cold_ts) / (T_ts_call - T_wasm_call))` (or `null` rendered as `∞` when JS/TS wins or host-API bound) + `typicalSessionCalls` + `amortizesInSession`.
    - Linear memory residency (`wasmLinearPages * 64 * residentThreads` across `main`, `4× worldgen`, `sim`, `render`, `audio worklets`), `unboundedMemoryCount`, and explicit `residencyClass` (`eager-resident`, `lazy-resident`, `ephemeral-disposable`, `shared-memory-candidate`).
- `tools/bench/src/public-export/build.ts` & `tools/bench/src/public-export/cli.ts`:
  - Combines verified Metal 3 GPU ledger runs (rejecting software adapters), coverage inventory, subsystem lifecycle scorecard, WASM fleet summary, and cold-boot bundle diet timeline into `docs/perf/public-benchmarks-snapshot.json`.
  - Adds `"export:public": "node src/public-export/cli.ts"` to `tools/bench/package.json` (zero dependency changes — `pnpm-lock.yaml` untouched).
- `docs/perf/public-benchmarks-snapshot.json`:
  - Checked-in, schema-validated `v: 1` snapshot generated from the real repo state.
- `tools/bench/src/public-export/public-export.test.ts`:
  - Tests schema validation, software-adapter rejection, deterministic byte-identical JSON output across repeated runs, exact `N_amortize` edge cases (`T_wasm >= T_ts`, `T_cold_wasm <= T_cold_ts`, zero calls), `.wat` `(memory ...)` bounded vs. unbounded parsing, coverage percentage calculation, and that the committed `docs/perf/public-benchmarks-snapshot.json` parses cleanly and covers all 19 `packages/*` + `apps/web` + `apps/collector`.

## Steps

1. Write `tools/bench/src/public-export/schema.ts` and `public-export.test.ts` first (covering schema invariants, software-adapter rejection, `N_amortize` math, `.wat` memory parsing, and full 19-package coverage checks).
2. Implement `wasm-scan.ts`, `inventory.ts`, `build.ts`, and `cli.ts`, ensuring `@arcward/tool-bench` keeps layer-8 compliance (zero `@arcward/*` package dependencies; mirrors budget constants cleanly like `scoreboard.ts`).
3. Add `"export:public"` script to `tools/bench/package.json` and run it to generate `docs/perf/public-benchmarks-snapshot.json`.
4. Run `pnpm --filter @arcward/tool-bench test:node`, `pnpm --filter @arcward/tool-bench typecheck`, `pnpm --filter @arcward/tool-bench lint`, and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- `docs/perf/public-benchmarks-snapshot.json` validates against `validatePublicBenchmarksSnapshot` and contains:
  - Verified Apple Metal 3 hardware entries (zero software adapters) with per-pass p50/p95 vs `SCOREBOARD_PASS_BUDGETS_MS` and `16.67 ms` `60 fps` budget.
  - All 19 `packages/*` + `apps/web` + `apps/collector` explicitly represented in `subsystems`, showcasing every pure JS/TS subsystem right alongside WASM subsystems with rationale, cold cost, steady-state latency, `N_amortize`, `64 KiB` × thread linear memory residency, unbounded-memory count, and `residencyClass`.
  - Accurate static WASM fleet summary matching the checked-in `.wasm`/`.wat` count and exact CI `.bench.*` package coverage (`4/19` until more suites land).
  - Cold-boot timeline against `170,000 B` initial HTML+preload gz and `90,000 B` `onboarding-boot` gz.
- Re-running `export:public` with fixed `--generated-at` produces byte-identical JSON (`<= 64 kB` raw / `<= 16 kB` gzip).
- Every non-test `.ts` file stays `<= 600` LOC; zero changes to `pnpm-lock.yaml` or `packages/core`.
- All tests and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-bench-public-ledger-export.md`.

## Out of scope

- Building the `/benchmarks` frontend UI (owned by `#5629` `web-public-benchmarks-page`).
- Building `GET /_/benchmarks/summary` or collector routing (owned by `#5628` and `#5630`).
- Adding new `.bench.ts` suites to the 15 unbenchmarked packages (separate follow-up performance waves; this task honestly tracks and surfaces the coverage gap).

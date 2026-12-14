# Work Log: Deterministic Public Benchmarks Ledger Export (`#5627`)

- **Date:** 2026-12-13
- **Issue:** `#5627` (`docs/tasks/bench-public-ledger-export.md`)
- **Design:** `docs/design/69-public-changelog-and-benchmarks.md` (§3.2–3.3)
- **Branch:** `antigravity/feat-5627-bench-public-export`

## Summary

Implemented the Layer-8 deterministic public benchmarks exporter under `tools/bench/src/public-export/` (`pnpm --filter @arcward/tool-bench export:public`) and generated the checked-in snapshot artifact `docs/perf/public-benchmarks-snapshot.json` (`v: 1`).

## Files Created / Modified (`owns` only)

- `tools/bench/src/public-export/schema.ts` — `PublicBenchmarksSnapshot` (`v: 1`) schema definitions, `computeColdFetchMs`, `computeAmortizeCalls` (`N_amortize`), `computeTotalResidentLinearKiB` (`64 KiB * pages * threads`), software-adapter guard (`isSoftwareAdapterLabel`), and `validatePublicBenchmarksSnapshot` (rejects software rasterisers, prototype-pollution keys, non-finite numbers, invalid residency/coverage math).
- `tools/bench/src/public-export/wasm-scan.ts` — Deterministic `.wasm` + sibling `.wat` scanner reusing `inspectWasmBinary` and `parseWatMemoryBounds`, computing raw/gzip sizes, `64 KiB` initial pages, bounded vs unbounded linear memory counts, fixed-width `v128` SIMD counts, and zero-import counts across `packages/`, `apps/`, and `demos/` (plus optional `--measure-compile` live V8 timing mode).
- `tools/bench/src/public-export/inventory.ts` — Dynamic `*.bench.*` suite coverage inventory across all `19` workspace packages plus `apps/web` and `apps/collector`, paired with the `21`-subsystem pure JS/TS vs WASM + WGSL decision and lifecycle scorecard.
- `tools/bench/src/public-export/build.ts` — Verified `docs/log/gpu` Apple Metal 3 hardware run collector (filtering out software adapters), hardware budget projector (`SCOREBOARD_FRAME_BUDGET_MS`, `SCOREBOARD_PASS_BUDGETS_MS`), cold-boot ratchet timeline (`COLD_BOOT_BUDGET_BYTES`), deterministic compact JSON serializer (`<= 64 kB` raw / `<= 16 kB` gzip).
- `tools/bench/src/public-export/cli.ts` — CLI entrypoint supporting `--out`, `--commit`, `--generated-at`, `--measure-compile`, and `--check` drift detection.
- `tools/bench/src/public-export/public-export.test.ts` — Unit & snapshot integration suite covering `N_amortize` edge cases, `.wat` memory limit parsing, software-adapter rejection, prototype-pollution guards, deterministic byte-identity, `21`-subsystem coverage, and `docs/perf/public-benchmarks-snapshot.json` validation.
- `tools/bench/package.json` — Added `"export:public": "node src/public-export/cli.ts"`.
- `docs/perf/public-benchmarks-snapshot.json` — Checked-in `v: 1` snapshot (`47,613 B` raw / `8,469 B` gz).

## Measured Snapshot Summary (`origin/main@78b6c3e51`)

- **Snapshot size:** `47,613 B` raw (`<= 65,536 B` cap) / `8,469 B` gzip-9 (`<= 16,384 B` cap).
- **Verified Apple Metal 3 GPU ledger runs:** `28` hardware entries (`0` software adapters).
- **Benchmark suite coverage:** `16 / 19` packages (`84.2%`) + `apps/web` (`1` suite) + `apps/collector` (`3` suites); remaining gaps are Layer-0/dev packages (`packages/core`, `packages/perfkit`, `packages/testkit`).
- **Subsystem scorecard:** `21` subsystems covering all `19` `packages/*` + `apps/web` + `apps/collector`.
- **WASM fleet:** `164` valid modules (`<= 4,096 B` cap), `487,093 B` raw, `266,156 B` individual gzip sum, `590` initial `64 KiB` pages (`36.88 MiB` single-instance), `52` unbounded memory modules, `11` fixed-width `v128` SIMD modules, `156` zero-import modules.

## Verification

- `pnpm --filter @arcward/tool-bench export:public` & `--check`: PASS (`Snapshot OK`).
- `pnpm --filter @arcward/tool-bench typecheck` & `lint`: PASS (`116` files checked).
- `pnpm --filter @arcward/tool-bench exec vitest run src/public-export/public-export.test.ts`: `7/7` tests PASS.
- `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: recorded separately on PR comments (noted pre-existing `origin/main` `main-red` failure in `tools/bench/src/server.test.ts` due to missing `virtual:arcward-flag-hub-catalog` in `tools/bench/src/flag-manifest.ts` after `#5751`).

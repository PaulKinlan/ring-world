---
id: bench-sim-suite
title: "Pure JS/TS-first and WASM-vs-TS benchmark suite across all 23 @arcward/sim systems (80k LOC, 26 WASM kernels)"
milestone: M4
wave: 38
package: packages/sim
owns:
  - packages/sim/src/**/*.bench.ts
  - packages/sim/package.json
depends_on: []
critical_path: false
size: M
design:
  - 05-architecture.md
  - 08-performance-and-observability.md
  - 12-living-world.md
  - 64-perf-dashboard-and-hill-climbing.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Establish complete pure-JS/TS-first and WASM-vs-TS benchmark coverage across `@arcward/sim` (`79,530` runtime TS LOC, `23` auto-discovered simulation systems, `26` checked-in `.wasm` modules, `0` `.bench.ts` files today) against the `FRAME_BUDGET_MS.sim <= 2.0 ms/frame` 60 Hz budget. Every simulation system — including pure-TS systems with zero WASM (`fly`, `transit`, `water` controller, `thermals`, `player` state machine, `worker` dispatch, `snapshots`, `edits`) AND all `26` WASM-backed systems (including the `4` currently tree-shaken kernels `ecology`, `rim-ascender`, `soaring`, `survival` and `6` eager top-level decoders) — must be benchmarked in pure JS/TS first so agents get an objective per-tick JS/TS vs. WASM decision table.

## Consumes

- Existing `@arcward/sim` worker loop and all 23 simulation systems (`player`, `fauna`, `ecology`, `survival`, `soaring`, `craft`, `transit`, `weather-terminator`, `atlas`, `artifacts`, `building`, `presence`, `rim-ascender`, `coriolis-hops`, `echo-stones`, `fly`, `thermals`, `water`, etc.).
- Existing `@arcward/worldgen` (`defaultGroundForRing`) and `@arcward/ringspec` (`presets.great`, `presets.small`).
- `FRAME_BUDGET_MS.sim` (`2.0 ms`) from `@arcward/core`.

## Produces

- `packages/sim/src/sim-tick.bench.ts`: whole-sim 60 Hz tick breakdown across all `23` systems (stationary, `60 m/s` flight, `150 m/s` high-speed flight, cell-boundary crossing) measuring pure-JS/TS baseline share `%` and total tick `p50`/`p95`/`max` vs. `2.0 ms` budget.
- `packages/sim/src/living-systems.bench.ts`: paired pure-JS/TS vs. WASM benchmarks for `fauna` (`stepFauna`, `stepCreatures` 192 creatures / 72 herds), `ecology` (stationary/moving/active-stepping/batch-64 — verifying pure-TS `local-cache` vs. tree-shaken `ecology-kernel.wasm`), `survival`, and `weather-terminator`.
- `packages/sim/src/movement-and-world.bench.ts`: paired pure-JS/TS vs. WASM benchmarks for `player` capsule sweep, `craft` + `chord`, `soaring`, `rim-ascender`, `coriolis-hops`, `artifacts`, `atlas` (`512`-feature scan — measuring real `N_amortize` on sub-`4 µs` pure TS!), `building`, `echo-stones`, and `presence` (`44`-byte pose + interpolation).
- `packages/sim/package.json`: additive `"bench": "vitest bench --run"` script.

## Steps

1. Inventory all `23` `@arcward/sim` systems and their pure-TS fallback toggles (zero production code edits).
2. Write `sim-tick.bench.ts` first to measure the full pure-TS tick profile and per-system share across stationary, cruise, and fast-flight scenarios.
3. Write `living-systems.bench.ts` and `movement-and-world.bench.ts` running paired pure-TS vs. WASM comparisons with identical deterministic seeds and checksum sinks, explicitly measuring cold compile/instantiate overhead and `N_amortize` for sub-`50 µs` kernels (`atlas`, `artifacts`, `coriolis-hops`, `echo-stones`, `building`, `presence`).
4. Add `"bench"` to `packages/sim/package.json` without changing dependencies or `pnpm-lock.yaml`.
5. Run `pnpm --filter @arcward/sim bench`, `tsc --noEmit`, `biome check`, and `@arcward/sim` Node tests; record full per-system JS/TS vs. WASM table in `docs/log/YYYY-MM-DD-bench-sim-suite.md`.

## Definition of done

- `pnpm --filter @arcward/sim bench` runs cleanly in Node (`< 45 s`) and reports `p50`/`p95` across all `23` sim systems against `FRAME_BUDGET_MS.sim <= 2.0 ms`.
- Pure JS/TS baselines are recorded for ALL `23` systems (both zero-WASM and WASM-backed), with apples-to-apples speedups, `N_amortize`, and clear flags for any kernel where pure JS/TS already beats amortized WASM.
- Zero edits outside `packages/sim/src/**/*.bench.ts` and `packages/sim/package.json` (plus work log).
- `pnpm check --strict` passes on the PR head.

## Out of scope

- Changing simulation runtime code, `.wat`/`.wasm` kernels, or removing eager top-level decoders (handled in `perf-wasm-residency-and-consolidation`).
- Editing `packages/core` or `tools/bench`.

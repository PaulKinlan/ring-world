---
id: perf-wasm-residency-and-consolidation
title: "Reclaim >= 45 MiB WASM linear RAM via disposable arenas, bounded maxPages, lazy decode & low-ROI pure-TS evaluation"
milestone: M4
wave: 38
package: packages/worldgen
owns:
  - packages/worldgen/src/water/carve/wasm/**
  - packages/worldgen/src/life/placement/wasm/pass2-batch/**
  - packages/worldgen/src/features/probe-wasm/**
  - packages/worldgen/src/overview/plants/wasm/**
  - packages/worldgen/src/ecology/init-wasm/**
  - packages/render/src/models/glb-wasm/**
  - packages/render/src/world-markings/wasm/**
  - packages/render/src/inscriptions/wasm/**
  - packages/render/src/migration-flocks/wasm/**
  - packages/sim/src/artifacts/wasm/**
  - packages/sim/src/atlas/wasm/**
  - packages/sim/src/coriolis-hops/wasm/**
  - packages/sim/src/echo-stones/wasm/**
  - packages/audio/src/stings/wasm/**
depends_on: []
critical_path: true
size: L
design:
  - 08-performance-and-observability.md
  - 64-perf-dashboard-and-hill-climbing.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Act directly on the highest-impact empirical findings from `docs/reviews/2026-12-13-wasm-residency-and-benchmark-coverage-audit.md` (`126.19 MiB` desktop / `59.63 MiB` mobile WASM linear RAM across `176` modules, `92` unbounded memories, `8` eager top-level base64 decoders, and extreme RAM-to-code bloat micro-kernels) to reclaim **`>= 45 MiB` of desktop resident WASM RAM** (`>= 20 MiB` on mobile) with **`0-ULP` bit-exact parity** and zero hot-loop regressions:
1. Make intermittent heavy-memory kernels (`carve-kernel.wasm` `96 pg × 6 = 36.00 MiB`, `overview/plants/plants-kernel.wasm` `12 pg × 4 = 3.00 MiB`, `ecology/init-wasm/ecology-init-kernel.wasm` `6 pg × 5 = 1.88 MiB`, `render/world-markings/atlas-kernel.wasm` `22 pg = 1.38 MiB`, `render/inscriptions/atlas-kernel.wasm` `8 pg = 0.50 MiB`, `render/models/glb-wasm/glb-kernel.wasm` `16 pg = 1.00 MiB`) **explicitly `ephemeral/disposable`** (releasing their linear `WebAssembly.Instance` after burst work completes while keeping the tiny compiled `WebAssembly.Module` cached) AND bound `maxPages` on every touched `.wat`!
2. Eliminate all **6 shipped eager top-level base64 decoders** (`sim/{artifacts,atlas,coriolis-hops,echo-stones}`, `render/migration-flocks`, `audio/stings`) so zero bytes decode on module import before first call.
3. Evaluate `pass2-batch` (`4` kernels = `50` pages × `4` workers = `12.50 MiB`) for bounded memory + idle release or shared-memory/arena consolidation, and empirically benchmark `probe-waterfall-kernel.wasm` (`230 B` code -> `640 KiB` RAM across `5` threads, `2,849×` bloat!) and `models/glb-kernel.wasm` (`979 B` -> `1.00 MiB`) against pure JS/TS (`JS_WINS_REVERT` if pure TS matches or beats amortized WASM, while preserving `0-ULP` parity!).

## Consumes

- Audit baselines and exact module telemetry in `docs/reviews/2026-12-13-wasm-residency-and-benchmark-coverage-audit.md` and `docs/design/70-llm-wasm-decision-framework.md`.
- Existing `.wat`, `build.ts`, `bytes.ts`, `runtime.ts`/`index.ts`, and differential `0-ULP` parity tests in each owned WASM folder.
- `tools/check/src/wasm-budget.ts` invariants (`<= 4,096 B`, sibling `.wat`, `0` new imports — NOTE: do not introduce unapproved WASM imports; keep `0` imports unless approved in a separate check PR).

## Produces

- **Disposable / bounded heavy burst kernels (`>= 42 MiB` desktop RAM reclaimed):**
  - `packages/worldgen/src/water/carve/wasm/`: explicit `disposeCarveWasmInstance()` / post-`prepare` automatic or idle-timer release of the `96`-page (`6.0 MiB`) instance while caching the compiled `WebAssembly.Module` (`0.019 ms` re-instantiate when a new province prepares!), plus regression test verifying `0-ULP` parity across dispose/re-create cycles.
  - `packages/worldgen/src/overview/plants/wasm/` (`12 pg`, bound `maxPages`) and `packages/worldgen/src/ecology/init-wasm/` (`6/8 pg`): release instance after one-shot overview/init call completes.
  - `packages/render/src/world-markings/wasm/` (`22 pg`, bound `maxPages`), `packages/render/src/inscriptions/wasm/` (`8 pg`, bound `maxPages`), and `packages/render/src/models/glb-wasm/` (`16 pg`, bound `maxPages` — or pure-TS replacement if paired `ABBAABBA` proves `JS_WINS_REVERT`).
- **`pass2-batch` (`12.50 MiB` -> bounded & reduced):** bound `maxPages` on all 4 `.wat` files (`pass2-prep-prov`, `pass2-noise-single`, `pass2-noise-dual`, `pass2-filter-emit`), add `disposePass2BatchWasmInstances()` / idle-release after tile burst, and evaluate whether shrinking over-provisioned initial pages (with exact headroom check) saves additional RAM with `0-ULP` parity.
- **Lazy base64 decode on all 6 shipped eager decoders:** convert module top-level `const DECODED_WASM_BYTES = decodeBase64(...)` to lazy getters in `sim/{artifacts,atlas,coriolis-hops,echo-stones}`, `render/migration-flocks`, and `audio/stings`, with unit tests verifying zero decode before first use.
- **Micro-kernel ROI verdict on `probe-waterfall-kernel.wasm` (`230 B` / `640 KiB`):** run paired `ABBAABBA` pure-TS vs. WASM benchmark with `N_amortize` and RAM-to-code ratio; either replace with `0-ULP` pure TS (`JS_WINS_REVERT`) or trim to `1` bounded page + disposable if WASM genuinely wins.

## Steps

1. Start with the `#1` offender (`carve-kernel.wasm`, `36.00 MiB` desktop / `18.00 MiB` mobile): inspect callers of `carve-kernel` (`prepare.ts`), implement clean post-job / explicit instance release (keeping `WebAssembly.Module` cached so re-instantiation costs `< 0.03 ms`!), and verify `0-ULP` parity + no perf regression on `prepareProvinceCarve` and `water/carve` tests.
2. Convert the remaining one-shot/burst heavy kernels (`overview/plants`, `ecology/init-wasm`, `render/world-markings`, `render/inscriptions`, `render/models/glb-wasm`) to bounded `maxPages` + disposable instances (rebuilding `.wasm` + `bytes.ts` via each folder's `node build.ts` and checking `node build.ts --check`).
3. Bound `maxPages` and add idle/explicit release across `pass2-batch/` (`4` kernels); verify `life/placement` `0-ULP` parity and tile-gen budget (`<= 4 ms`).
4. Remove top-level eager base64 decoding across the 6 shipped eager decoders (`sim/{artifacts,atlas,coriolis-hops,echo-stones}`, `render/migration-flocks`, `audio/stings`) and add unit test assertions.
5. Run paired `ABBAABBA` pure-TS vs. WASM evaluation on `probe-waterfall-kernel.wasm` and `glb-kernel.wasm`; apply the objective Design 70 verdict (`JS_WINS_REVERT` or bounded disposable) with `0-ULP` parity verified.
6. Re-measure total desktop & mobile resident linear RAM (`MiB`) and cold compile/decode ms; record exact before-vs-after numbers in `docs/log/YYYY-MM-DD-perf-wasm-residency-and-consolidation.md`.

## Definition of done

- Estimated steady-state desktop resident WASM linear RAM drops by **`>= 45 MiB`** (from `126.19 MiB` to `<= 81 MiB`; mobile from `59.63 MiB` to `<= 39 MiB`) with zero regressions in hot-loop `p50`/`p95` timings.
- All `6` shipped eager top-level base64 decoders are converted to lazy decode (`0` shipped eager decoders remaining).
- Every modified `.wat`/`.wasm` passes `node build.ts --check`, stays strictly `<= 4,096 B` with `0` new imports, and declares explicit bounded `maxPages`.
- Every modified subsystem passes `0-ULP` differential parity tests against pure TS (`workerd`-safe fallback preserved).
- Zero edits to `*.bench.ts`, `package.json`, `packages/core`, or `tools/*`.
- `pnpm check --strict` passes on the PR head.

## Out of scope

- Deleting the `14` tree-shaken `packages/` `.wasm` modules (requires a separate pruning decision once `bench-worldgen-suite`, `bench-sim-suite`, `bench-audio-suite`, `bench-render-cpu-suite`, and `bench-math-light-ringspec-suite` confirm zero needed call sites).
- Changing `apps/web/vite.config.ts` worker chunk duplication (`#5607` / `bench-web-boot-parse-fetch` follow-up).
- Changing `tools/check/src/wasm-budget.ts` to allow shared imported memories (would be a separate policy/tool PR if desired later).

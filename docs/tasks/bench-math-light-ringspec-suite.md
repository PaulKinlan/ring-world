---
id: bench-math-light-ringspec-suite
title: "Pure JS/TS-first and WASM lifecycle benchmark suite across detmath, noise, rng, light, ringspec, address & content"
milestone: M4
wave: 38
package: packages/light
owns:
  - packages/detmath/src/lifecycle.bench.ts
  - packages/noise/src/lifecycle.bench.ts
  - packages/rng/src/lifecycle.bench.ts
  - packages/light/src/**/*.bench.ts
  - packages/light/package.json
  - packages/ringspec/src/**/*.bench.ts
  - packages/ringspec/package.json
  - packages/address/src/**/*.bench.ts
  - packages/address/package.json
  - packages/content/src/**/*.bench.ts
  - packages/content/package.json
depends_on: []
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 02-star-and-day-night.md
  - 07-world-addresses.md
  - 08-performance-and-observability.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Provide complete pure-JS/TS-first benchmark coverage across all seven foundational math, lighting, ring-physics, addressing, and content packages (`@arcward/detmath`, `@arcward/noise`, `@arcward/rng`, `@arcward/light`, `@arcward/ringspec`, `@arcward/address`, `@arcward/content`) plus `@arcward/core`'s read-only pure-TS coordinate helpers (`deltaPosS`, `floorMod`, `absS`) measured from `@arcward/ringspec`. Explicitly benchmark the four ZERO-WASM packages (`rng`, `ringspec`, `address`, `content`) in pure JS/TS first to prove they belong in pure TS (`JS_WINS` / `SKIP`), upgrade `detmath` (`4` WASMs, `0-ULP` determinism gate) and `noise` (`3` WASMs — currently `100%` tree-shaken in `apps/web/dist`!) with full lifecycle compile/residency/amortization checks, and establish apples-to-apples pure-TS vs. `light-kernel.wasm` benchmarks for `@arcward/light`.

## Consumes

- Existing public APIs of `@arcward/core` (read-only), `@arcward/detmath`, `@arcward/noise`, `@arcward/rng`, `@arcward/light`, `@arcward/ringspec`, `@arcward/address`, and `@arcward/content`.
- Existing `.bench.ts` baselines in `packages/detmath/src/`, `packages/noise/src/noise.bench.ts`, and `packages/rng/src/rng.bench.ts`.

## Produces

- `packages/light/src/light.bench.ts` & `"bench"` script in `packages/light/package.json`: pure-TS vs. `light-kernel.wasm` (`4,052 B`, `2 pg`) across `squares`, `orbital`, `artificial`, `faults`, `lightAtBatchWithFaultsInto(1024)`, and `spectacle` eclipse timing — recording real speedup (`~1.1×–1.5×` per prior profile!) and full lifecycle `N_amortize` verdict.
- `packages/ringspec/src/ringspec.bench.ts` & `"bench"` script in `packages/ringspec/package.json`: pure-TS ring parameter derivation, preset materialization, physics helpers, plus `@arcward/core` `deltaPosS` / `floorMod` / `absS` hot coordinate loops.
- `packages/address/src/address.bench.ts` & `"bench"` script in `packages/address/package.json`: pure-TS URL parsing, coordinate encoding/decoding, canonicalization, and slug/seed derivation.
- `packages/content/src/content.bench.ts` & `"bench"` script in `packages/content/package.json`: pure-TS manifest/catalog lookup, lore/province/species table indexing, and deterministic seed selection.
- `packages/detmath/src/lifecycle.bench.ts`: measures cold decode/compile/instantiate across all `4` `detmath` modules (`detmath-elem`, `detmath-pow`, `detmath-rempio2`, `detmath-trig`), worker-seeding (`postMessage(WebAssembly.Module)`) vs. fresh compile, and pure-TS vs. WASM `dsin`/`dcos`/`dexp`/`dpow`/`datan2` (`0-ULP` determinism gate).
- `packages/noise/src/lifecycle.bench.ts`: apples-to-apples pure-TS `fbm2`/`ridged2`/`warp2` vs. the `3` checked-in `packages/noise` `.wasm` modules (`noise-fractal`, `noise-tile`, `noise-warp`), quantifying whether those currently tree-shaken modules should be wired or removed.
- `packages/rng/src/lifecycle.bench.ts`: pure-TS PRNG throughput (`splitmix32`/`xoshiro` stream batching) confirming zero WASM justification.

## Steps

1. Write pure-TS benchmarks FIRST for all zero-WASM packages (`ringspec`, `address`, `content`, `rng`) and confirm sub-microsecond hot paths with checksum sinks.
2. Write `packages/light/src/light.bench.ts` comparing pure-TS vs. `light-kernel.wasm` across scalar (`50k` calls) and batch (`1,024`-sample) workloads, including cold compile + `2`-page residency and `N_amortize`.
3. Write `detmath/src/lifecycle.bench.ts` and `noise/src/lifecycle.bench.ts` measuring both pure-TS and WASM paths plus cold compile/instantiate and shared sibling memory (`rem.mem`, `base.mem`).
4. Add `"bench": "vitest bench --run"` scripts to `packages/{light,ringspec,address,content}/package.json` without modifying dependencies or `pnpm-lock.yaml`.
5. Run all seven package benchmarks, `tsc --noEmit`, `biome check`, and Node unit tests; record the complete 7-package pure-JS/TS vs. WASM decision table in `docs/log/YYYY-MM-DD-bench-math-light-ringspec-suite.md`.

## Definition of done

- All 7 packages (`detmath`, `noise`, `rng`, `light`, `ringspec`, `address`, `content`) have working `pnpm --filter <pkg> bench` commands running cleanly in Node (`< 30 s` combined).
- Produces clear empirical verdicts for `light-kernel.wasm` (`ALGO_TS_FIRST` / `WAT_KEEP` / `JS_WINS_REVERT`) and the `3` tree-shaken `packages/noise` WASM kernels, plus confirms `detmath`'s `0-ULP` determinism gate.
- Zero edits to `packages/core` or runtime production `.ts`/`.wat`/`.wasm` files.
- `pnpm check --strict` passes on the PR head.

## Out of scope

- Editing `packages/core` (must stay in a separate `contract` PR if ever changed).
- Deleting or rewriting `packages/noise` or `packages/light` WASM kernels (benchmarks & evidence first).

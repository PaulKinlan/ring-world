# Session log: refresh `/benchmarks`, `/changelog`, and static `docs/` (#6974)

- **Date:** 2026-12-16
- **Issue:** #6974 (Refs #5376, #5374)
- **Branch:** `antigravity/docs-benchmarks-changelog-6974`

## Summary

Refreshed the public `/benchmarks` JSON snapshot, `/changelog`, and static GitHub Pages output (`docs/`) against `origin/main@2271ff974`, capturing the Dec 16 cold-boot bundle diet (`-42 kB`+ gz cumulative from baseline), batched `v128` SIMD terrain evaluation & edge MCP acceleration, and the 20+ file modularization wave.

## Measurements (`origin/main@2271ff974`)

- **Live `@arcward/web` production build cold-boot gzip sizes (`apps/web/dist`):**
  - `initialHtmlAndPreloadGz`: `71,114 B` (`7` initial preload assets, ceiling tightened to `72,500 B` / `8` assets)
  - `onboarding-boot`: `46,393 B` gz (ceiling `48,000 B`)
  - `boot-features`: `51,421 B` gz (ceiling `54,500 B`)
  - `worldgen-boot`: `7,349 B` gz (ceiling `8,000 B`)
  - Frame-1 `default-passes`: `182,268 B` gz (ceiling `188,000 B`)
  - `render-boot`: `47,460 B` gz
- **Worldgen & edge collector live benchmarks:**
  - `terrain.bench.ts` (`node (bench)`): `heightAt` WASM `0.9 us` (`5.86x` vs TS `5.5 us`), `tile-L0(great)` WASM `354.0 us` (`22.06x` vs TS `7,808.0 us`), `v2-tile-L0(great)` WASM `287.5 us` (`8.29x` vs TS `2,383.8 us`), `alpine-fjord` `274.8 us` (`229.77x`), `oneill-banded` `274.4 us` (`228.33x`); `v2.test.ts` incremental delta `-0.0798 ms` norm (`v1=0.4235 ms`, `v2=0.3393 ms`); `wasm-scalar.test.ts` `heightAt=2.438 us`.
  - `apps/collector` `edge-router.bench.ts`: `MCP sampleLocalGridFast (17x17, ocean)` `p50=0.548 ms` (`1,813 ops/s`), `river valley` `mean=1.878 ms` (`533 ops/s`), `MCP renderTopoCard(horizon, 111-pt)` `mean=0.375 ms` (`2,678 ops/s`).
- **Snapshot & static site outputs:**
  - `docs/perf/public-benchmarks-snapshot.json`: `52,008 B` raw, `10,024 B` gz (`<= 16 KiB`), `28` GPU runs, `21` subsystems (`6/6` WASM packages `amortizesInSession: true`), `149` WASM modules (`144` SIMD, `0` unbounded, `548` pages = `34.25 MiB`), `510` remaining files / `434,746` cap LOC in `god-files-allowlist.json`.
  - Added player changelog entry `docs/changelog/2026-12-16-slimmer-starts-faster-terrain-and-cleaner-codebase.md` (`17` entries total) and rebuilt `docs/index.html` and `docs/changelog/index.html` (`tools/site/build.test.ts` `6/6` passed).
- **Stage-1 pre-checks:** `@arcward/tool-bench` `typecheck` passed, `lint` (`188` files) clean, `test:node` `30/30` files (`191/191` tests), `@arcward/web` `dev/benchmarks.test.ts` `4/4`, `node tools/check/src/cli.ts` `24/24` repo checks passed.

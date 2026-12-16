# Session log: refresh `/benchmarks`, `/changelog`, and static `docs/` (#6974)

- **Date:** 2026-12-16
- **Issue:** #6974 (Refs #5376, #5374)
- **Branch:** `antigravity/docs-benchmarks-changelog-6974`

## Summary

Refreshed the public `/benchmarks` JSON snapshot, `/changelog`, and static GitHub Pages output (`docs/`) against `origin/main@eaa1d8ca4`, capturing the Dec 16 cold-boot bundle diet (`-42 kB`+ gz cumulative from baseline), batched `v128` SIMD terrain evaluation & edge MCP acceleration, and the 42-file (`-78,960` cap LOC) modularization wave.

## Measurements (`origin/main@eaa1d8ca4`)

- **Live `@arcward/web` production build cold-boot gzip sizes (`apps/web/dist`):**
  - `initialHtmlAndPreloadGz`: `71,127 B` (`7` initial preload assets, ceiling tightened to `72,500 B` / `8` assets)
  - `onboarding-boot`: `46,406 B` gz (ceiling `48,000 B`)
  - `boot-features`: `51,430 B` gz (ceiling `54,500 B`)
  - `worldgen-boot`: `7,349 B` gz (ceiling `8,000 B`)
  - Frame-1 `default-passes`: `183,585 B` gz (ceiling `188,000 B`)
  - `render-boot`: `47,462 B` gz
- **Worldgen & edge collector live benchmarks:**
  - `terrain.bench.ts` (`node (bench)`): `heightAt` WASM `0.9 us` (`5.86x` vs TS `5.5 us`), `tile-L0(great)` WASM `354.0 us` (`22.06x` vs TS `7,808.0 us`), `v2-tile-L0(great)` WASM `287.5 us` (`8.29x` vs TS `2,383.8 us`), `alpine-fjord` `274.8 us` (`229.77x`), `oneill-banded` `274.4 us` (`228.33x`); `v2.test.ts` incremental delta `-0.0798 ms` norm (`v1=0.4235 ms`, `v2=0.3393 ms`); `wasm-scalar.test.ts` `heightAt=2.438 us`.
  - `apps/collector` `edge-router.bench.ts`: `MCP sampleLocalGridFast (17x17, ocean)` `p50=0.548 ms` (`1,813 ops/s`), `river valley` `mean=1.878 ms` (`533 ops/s`), `MCP renderTopoCard(horizon, 111-pt)` `mean=0.375 ms` (`2,678 ops/s`).
- **Modularization & snapshot outputs (`origin/main@eaa1d8ca4`):**
  - `tools/check/src/ratchets/god-files-allowlist.json`: `489` remaining entries / `399,329` cap LOC (down from `531` / `478,289` at `58fc3e93d`: `42` files graduated, `-78,960` cap LOC; `0` files `>2,000` LOC repo-wide; `0` runtime `packages/render/src/` files `>1,000` LOC).
  - `docs/perf/public-benchmarks-snapshot.json`: `52,000 B` raw (`<= 64 KiB`), `10,037 B` gz (`<= 16 KiB`), `28` GPU runs, `21` subsystems (`6/6` WASM packages `amortizesInSession: true`), `149` WASM modules (`144` SIMD, `0` unbounded, `548` pages = `34.25 MiB`), with `coldBootTimeline.points[13].note` (`201` chars `<= 240`) decoded cleanly by `@arcward/web` (`dev/benchmarks.test.ts` `4/4` passed).
  - Added player changelog entry `docs/changelog/2026-12-16-slimmer-starts-faster-terrain-and-cleaner-codebase.md` (`17` entries total, `19` PRs `<= 20`) and rebuilt `docs/index.html` and `docs/changelog/index.html` (`tools/site/build.test.ts` `6/6` passed; `apps/collector/scripts/build-for-deploy.mjs` passed).
- **Stage-1 off-GPU checks:** `35fc9f236` (`16 s`) and `7f310704e` (`6 s`, after `prs <= 20` fix) passed `env -u CI pnpm check --strict --browser=none` (`24/24` repo checks, `@arcward/tool-bench:test:node` `30/30` / `191/191`).
- **Stage-2 full check + real GPU visual parity (`origin/main@f073c8949` merged):** trimmed `HISTORICAL_COLD_BOOT_POINTS[13].note` to `201` chars (`<= 240` decoder ceiling), ran `env -u CI pnpm --filter @arcward/web exec vitest run --project node dev/benchmarks.test.ts` (`4/4` passed), `node apps/collector/scripts/build-for-deploy.mjs`, `env -u CI pnpm install --frozen-lockfile && env -u CI pnpm check`, and `env -u CI pnpm --filter @arcward/tool-bench test:browser` (`17/17`), recorded on PR #6975.

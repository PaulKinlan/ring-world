# Log: Refresh Public `/benchmarks` Snapshot (#6291)

- **Issue:** #6291 (`perf`, `found`, `size-S`)
- **Branch:** `antigravity/perf-6291-refresh-benchmarks-snapshot`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`4fa1001d1`)

## Summary of Changes

1. **Cold-Boot & LoAF Milestone Point (`tools/bench/src/public-export/build.ts`):**
   - Built `@arcward/web` (`pnpm --filter @arcward/web build`) on `4fa1001d1` and verified `bundle-budget` (`0` errors):
     - `initialHtmlAndPreloadGz`: **`111,051 B`** (`3,949 B` under `115,000 B` ceiling)
     - `onboardingBootGz`: **`45,975 B`** (`onboarding-boot-B29o2VMx.js`, `44,025 B` under `90,000 B` ceiling)
   - Appended the `2026-12-14` (`4fa1001d1`) milestone point to `HISTORICAL_COLD_BOOT_POINTS` capturing the Round-3 cold-boot & gesture LoAF reductions (#6239, #6241, #6249, #6281).

2. **Public Benchmarks Snapshot (`docs/perf/public-benchmarks-snapshot.json`):**
   - Ran full Node logic suite (`CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json /tmp/logic-ledger.json`): **`32/32` suites passed (`0` parity failures)** across all **`18`** benchmarked subsystems (`16/19 = 84.2%` packages + `apps/web` + `apps/collector`).
   - Key measured steady-state updates ingested into `subsystems`:
     - `packages/audio` (`soundscape` `4096f`): `3,700.5 us` TS vs `209.458 us` WASM (**`17.667x`**)
     - `packages/render` (`inscriptions.glyphAtlas 768x512`): `42,537 us` TS vs `353.083 us` WASM (**`120.473x`**)
     - `packages/worldgen` (`alpine-fjord tile-L0`): `55,713 us` TS vs `278.584 us` WASM (**`199.986x`**)
     - `packages/sim` (`terminator batch-64`): `229.667 us` TS vs `9.208 us` WASM (**`24.942x`**)
     - `packages/detmath` (`pow`): `1,025.395 us` TS vs `83.209 us` WASM (**`12.323x`**)
     - `packages/light` (`artificial 5k`): `11,421.166 us` TS vs `4,207.166 us` WASM (**`2.715x`**)
   - Regenerated via `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger /tmp/logic-ledger.json --commit 4fa1001d1` and verified byte-identical with `--check`:
     - Size: **`48,098 B` raw** (`<= 65,536 B`), **`8,707 B` gzip** (`<= 16,384 B`)
     - Fleet: **`149` WASM modules** (`466,476 B` raw / `251,195 B` gz, `610` initial pages = `38.13 MiB`, **`0` unbounded linear memories**, **`49` `v128` SIMD modules**, `141` zero-import modules)
     - Coverage: **`21` subsystems**, **`28` Apple Metal 3 hardware GPU runs**, **`5` cold-boot timeline points**.

## Verification

- `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger /tmp/logic-ledger.json --commit 4fa1001d1 --check`: `Snapshot OK (48098 B raw, 8707 B gz, 28 GPU runs, 21 subsystems)`.
- `pnpm --filter @arcward/tool-bench test:node`: `28/28` test files (`169/169` tests), `public-export.test.ts` `9/9` passed.
- `pnpm --filter @arcward/web exec vitest run dev/benchmarks.test.ts src/benchmarks/benchmarks.test.ts`: `2/2` test files (`7/7` tests) passed.
- Stage 2 exact-head `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict`: executed on PR branch head.

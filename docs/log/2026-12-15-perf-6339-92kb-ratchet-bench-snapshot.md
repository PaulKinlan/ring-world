# Log: Ratchet Bare `/` Cold-Boot Budget to 92 KiB gz & Refresh `/benchmarks` Snapshot (#6339)

- **Issue:** #6339 (`perf`, `found`, `size-S`)
- **Branch:** `antigravity/perf-6339-92kb-ratchet-bench-snapshot`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`3b615ce4b`, merged cleanly)

## Summary of Changes

1. **Cold-Boot Gzip Budget Ratchet (`tools/check/src/ratchets/bundle-budget.ts`, `tools/check/src/ratchets/ratchets.test.ts`):**
   - Built `@arcward/web` (`pnpm --filter @arcward/web build`) on merged `origin/main@3b615ce4b` and measured `apps/web/dist`:
     - `initialHtmlAndPreloadGz`: **`87,070 B`** (**`4,930 B`** headroom under new `92,000 B` cap; `-45.4%` from `159,584 B` initial baseline)
     - `onboardingBootGz`: **`46,622 B`** (`onboarding-boot-BPTUliqe.js`; `43,378 B` headroom under `90,000 B` cap)
   - Tightened `COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz` from `102_000` to **`92_000`** (`92,000 B` gz) and updated `ratchets.test.ts` ceiling assertion (`<= 92_000`).

2. **Public `/benchmarks` Snapshot & Budget Synchronization (`tools/bench/src/public-export/build.ts`, `inventory.ts`, `public-export.test.ts`, `docs/perf/public-benchmarks-snapshot.json`):**
   - Tightened `COLD_BOOT_BUDGETS.initialHtmlAndPreloadGz` in `build.ts` from `102_000` to **`92_000`**, updated `apps/web` `budgetLabel` in `inventory.ts` (`preload <= 92 kB gz`), and updated `public-export.test.ts` to assert `92_000`.
   - Appended the `2026-12-15` (`3b615ce4b`) milestone point (`initialHtmlAndPreloadGz: 87_070`, `onboardingBootGz: 46_622`) to `HISTORICAL_COLD_BOOT_POINTS`.
   - Ran full Node logic benchmarks (`CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json ...`) on merged `origin/main@3b615ce4b`: **`32/32` suites passed (`512` tasks, `159` pairs, `0` parity failures)**:
     - `apps/web`: `render-boot closure (8 chunks)` `10.488 ms` (`sim-boot closure (8 chunks)` `6.75 ms`, `worldgen-boot closure (6 chunks)` `7.20 ms`)
     - `packages/audio` (`soundscape` `4096f`): `3.998 ms` TS vs `219.875 us` WASM (**`18.183x`**)
     - `packages/noise` (`warp2Tile 65x65`): `658.667 us` (`pure-ts`, `0` WASM)
     - `packages/worldgen`: `alpine-fjord tile-L0` `46.931 ms` TS vs `291.708 us` WASM (**`160.883x`**), `overview(512x32)` `37.85 ms` TS vs `544.21 us` WASM (**`69.55x`**), `telescope(view+patch)` `45.81 ms` TS vs `5.88 ms` WASM (**`7.79x`**), `waterNetwork(small)` `9.27 ms` TS vs `1.79 ms` WASM (**`5.17x`**)
     - `packages/render`: `inscriptions.glyphAtlas 768x512` `44.003 ms` TS vs `360.604 us` WASM (**`122.026x`**), `ambient.horizon 65x65` `944.23 us` TS vs `125.92 us` WASM (**`7.50x`**)
     - `packages/sim` (`terminator batch-64`): `233.417 us` TS vs `9.958 us` WASM (**`23.440x`**)
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` (`--commit 3b615ce4b --generated-at 2026-12-15T03:56:54Z`) and verified `--check` + schema validator:
     - Size: **`48,553 B` raw** (`<= 65,536 B`), **`8,841 B` gzip** (`<= 16,384 B`)
     - Fleet: **`149` WASM modules** (`0` unbounded linear memories, `53` `v128` SIMD modules, `141` zero-import modules)
     - Coverage: **`21` subsystems** (`16/19 = 84.2%`), **`28` Apple Metal 3 GPU runs**, **`6` cold-boot timeline points**.

## Verification

- `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger ... --commit 3b615ce4b --generated-at 2026-12-15T03:56:54Z --check`: `Snapshot OK (48553 B raw, 8841 B gz, 28 GPU runs, 21 subsystems)`.
- `pnpm --filter @arcward/tool-bench test:node`: `28/28` files (`169/169` tests) passed.
- `pnpm --filter @arcward/tool-check test:node`: `29/29` files (`225/225` tests) passed.
- `pnpm --filter @arcward/web exec vitest run dev/benchmarks.test.ts src/benchmarks/benchmarks.test.ts`: `2/2` files (`7/7` tests) passed.
- Stage 1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium): recorded on final commit before requesting `[chromium-slot]` for Stage 2 (`@arcward/tool-bench:test:browser`).

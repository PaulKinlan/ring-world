# Log: Ratchet Bare `/` to 75 KiB gz, Add Frame-1 `default-passes` Ratchet (310 KiB gz), and Refresh `/benchmarks` Snapshot (#6434)

- **Issue:** #6434 (`found`, `perf`, `size-S`, refs `#5374`, `#5376`)
- **Branch:** `antigravity/perf-6434-75kb-frame1-ratchet-snapshot`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`bdeb94507`)

## Summary of Changes

1. **Bare `/` & Frame-1 Cold-Boot Gzip Ratchets (`tools/check/src/ratchets/bundle-budget.ts`, `ratchets.test.ts`):**
   - Built `@arcward/web` (`pnpm --filter @arcward/web build`) on `origin/main@bdeb94507` and measured `apps/web/dist`:
     - `initialHtmlAndPreloadGz` (default `gzipSync`): **`70,587 B`** (`70,496 B` gz9; **`4,413 B`** headroom under new `75,000 B` cap; `-55.8%` from `159,584 B` Wave 33 baseline).
     - `onboardingBootGz`: **`46,598 B`** (`46,453 B` gz9; `43,402 B` headroom under `90,000 B` cap).
     - Frame-1 `assets/default-passes-*.js`: **`284,832 B`** (`990,355 B` raw; `283,995 B` gz9; **`25,168 B`** headroom under new **`310,000 B`** cap, `-62.0%` from `747,431 B` gz9 pre-split baseline).
   - Tightened `COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz` (`92_000 -> 75_000`), added `COLD_BOOT_BUDGET_BYTES.frame1DefaultPassesGz = 310_000`, generalized active chunk lookup via `collectChunksByRefOrSingleDisk` (`onboarding-boot-*.js` from initial preloads and `default-passes-*.js` from `render-boot-*.js`), and added unit coverage in `ratchets.test.ts`.

2. **Public `/benchmarks` Snapshot & Timeline Refresh (`tools/bench/src/public-export/{build,inventory,public-export.test}.ts`, `docs/perf/public-benchmarks-snapshot.json`):**
   - Tightened `COLD_BOOT_BUDGETS.initialHtmlAndPreloadGz` (`92_000 -> 75_000`), updated `apps/web` `budgetLabel` (`preload <= 75 kB gz`), updated `public-export.test.ts`, and appended the `2026-12-15` (`bdeb94507`) Wave 62–63 milestone point (`70_587 B` initial / `46_598 B` onboarding).
   - Ran full Node logic benchmarks (`CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json ...`) on `bdeb94507`: **`32/32` suites passed (`514` tasks, `159` pairs, `0` parity failures)**:
     - `packages/worldgen`: `oneill-banded tile-L0` `54.76 ms` TS vs `287.65 us` WASM (**`190.36x`**), `alpine-fjord tile-L0` `53.57 ms` TS vs `280.88 us` WASM (**`190.73x`**), `overview(512x32)` `35.28 ms` TS vs `492.25 us` WASM (**`71.67x`**), `waterNetwork(small)` `10.76 ms` TS vs `1.12 ms` WASM (**`9.62x`**), `carveTileGrid` `635.00 us` TS vs `20.83 us` WASM (**`30.48x`**), `telescope(view+patch)` `44.91 ms` TS vs `5.64 ms` WASM (**`7.96x`**)
     - `packages/render`: `inscriptions.glyphAtlas 768x512` `45.41 ms` TS vs `359.79 us` WASM (**`126.20x`**), `ambient.horizon 65x65` `972.54 us` TS vs `126.21 us` WASM (**`7.71x`**)
     - `packages/audio` (`soundscape` `4096f`): `3.845 ms` TS vs `209.42 us` WASM (**`18.36x`**)
     - `packages/sim` (`terminator batch-64`): `228.25 us` TS vs `9.79 us` WASM (**`23.31x`**)
     - `packages/noise` (`warp2Tile 65x65`): `657.00 us` (`pure-ts`, `0` WASM)
     - `apps/collector` (`render_topo_card land/river (17x17 CPU SVG)`): `3,495.10 us` (`pure-ts`, `0` WASM)
     - `apps/web`: `render-boot closure (8 chunks)` `11.12 ms` (`sim-boot` `6.60 ms`, `worldgen-boot` `6.99 ms`)
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` (`--commit bdeb94507 --generated-at 2026-12-15T05:49:49Z`):
     - Size: **`48,923 B` raw** (`<= 65,536 B`), **`8,971 B` gz** (`<= 16,384 B`)
     - Fleet: **`150` WASM modules** (`472,337 B` raw, `612` total initial pages = `38.25 MiB` single-instance, `0` unbounded, **`56` `v128` SIMD modules**, **`142` zero-import modules**)
     - Coverage: **`21` subsystems** (`16/19 = 84.2%`), **`28` Apple Metal 3 GPU runs**, **`7` cold-boot timeline points**.

## Verification

- `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger ... --commit bdeb94507 --generated-at 2026-12-15T05:49:49Z --check`: `Snapshot OK (48923 B raw, 8971 B gz, 28 GPU runs, 21 subsystems)`.
- `pnpm --filter @arcward/tool-bench test:node`: `28/28` files (`169/169` tests) passed.
- `pnpm --filter @arcward/tool-check test:node`: `29/29` files (`225/225` tests) passed.
- `pnpm --filter @arcward/web exec vitest run dev/benchmarks.test.ts src/benchmarks/benchmarks.test.ts`: `2/2` files (`7/7` tests) passed.
- `node --test tools/site/build.test.ts`: `6/6` tests passed.
- Stage 1 (`0` Chromium): `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run on committed branch before `[chromium-slot]` Stage 2.

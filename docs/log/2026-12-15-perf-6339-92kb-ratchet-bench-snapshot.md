# Log: Ratchet Bare `/` Cold-Boot Budget to 92 KiB gz & Refresh `/benchmarks` Snapshot (#6339)

- **Issue:** #6339 (`perf`, `found`, `size-S`)
- **Branch:** `antigravity/perf-6339-92kb-ratchet-bench-snapshot`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`7932abd15`)

## Summary of Changes

1. **Cold-Boot Gzip Budget Ratchet (`tools/check/src/ratchets/bundle-budget.ts`, `tools/check/src/ratchets/ratchets.test.ts`):**
   - Built `@arcward/web` (`pnpm --filter @arcward/web build`) on `origin/main@7932abd15` and measured `apps/web/dist`:
     - `initialHtmlAndPreloadGz`: **`86,923 B`** (`-8,877 B` vs `95,800 B` prior baseline; **`5,077 B`** headroom under new `92,000 B` cap; `-45.5%` from `159,584 B` initial baseline)
     - `onboardingBootGz`: **`46,578 B`** (`onboarding-boot-G7sdusqv.js`; `43,422 B` headroom under `90,000 B` cap)
   - Tightened `COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz` from `102_000` to **`92_000`** (`92,000 B` gz) and updated `ratchets.test.ts` ceiling assertion (`<= 92_000`).

2. **Public `/benchmarks` Snapshot & Budget Synchronization (`tools/bench/src/public-export/build.ts`, `inventory.ts`, `public-export.test.ts`, `docs/perf/public-benchmarks-snapshot.json`):**
   - Tightened `COLD_BOOT_BUDGETS.initialHtmlAndPreloadGz` in `build.ts` from `102_000` to **`92_000`**, updated `apps/web` `budgetLabel` in `inventory.ts` (`preload <= 92 kB gz`), and updated `public-export.test.ts` to assert `92_000`.
   - Appended the `2026-12-15` (`7932abd15`) milestone point (`initialHtmlAndPreloadGz: 86_923`, `onboardingBootGz: 46_578`) to `HISTORICAL_COLD_BOOT_POINTS`.
   - Ran full Node logic benchmarks (`CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json /tmp/logic-ledger-6339.json`): **`32/32` suites passed (`512` tasks, `159` pairs, `0` parity failures)**:
     - `apps/web`: `render-boot closure (7 chunks)` `10.60 ms` (`sim-boot closure (8 chunks)` dropped to `10.47 ms` post-#6318)
     - `packages/audio` (`soundscape` `4096f`): `3,908.854 us` TS vs `220.583 us` WASM (**`17.721x`**)
     - `packages/noise` (`warp2Tile 65x65`): `657.188 us` (`pure-ts`, `0` WASM)
     - `packages/worldgen` (`alpine-fjord tile-L0`): `52.00 ms` TS vs `295.04 us` WASM (**`176.24x`**)
     - `packages/render` (`inscriptions.glyphAtlas 768x512`): `45.49 ms` TS vs `361.02 us` WASM (**`126.00x`**)
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` (`--commit 7932abd15`) and verified `--check` + schema validator:
     - Size: **`48,562 B` raw** (`<= 65,536 B`), **`8,860 B` gzip** (`<= 16,384 B`)
     - Fleet: **`149` WASM modules** (`466,508 B` raw / `251,206 B` gz, `610` initial pages = `38.13 MiB`, **`0` unbounded linear memories**, **`49` `v128` SIMD modules**, `141` zero-import modules)
     - Coverage: **`21` subsystems** (`16/19 = 84.2%`), **`28` Apple Metal 3 GPU runs**, **`6` cold-boot timeline points**.

## Verification

- `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger /tmp/logic-ledger-6339.json --commit 7932abd15 --check`: `Snapshot OK (48563 B raw, 8858 B gz, 28 GPU runs, 21 subsystems)` (prior to `apps/web` `budgetLabel` sync `115 -> 92 kB gz`, then re-serialized and schema-validated at `48562 B` raw / `8860 B` gz).
- Stage 1 strict off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium): recorded on Draft PR commit.

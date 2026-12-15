# Log: Ratchet Bare `/` Cold-Boot Budget to 92 KiB gz & Refresh `/benchmarks` Snapshot (#6339)

- **Issue:** #6339 (`perf`, `found`, `size-S`)
- **Branch:** `antigravity/perf-6339-92kb-ratchet-bench-snapshot`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`750a9a413`, merged cleanly)

## Summary of Changes

1. **Cold-Boot Gzip Budget Ratchet (`tools/check/src/ratchets/bundle-budget.ts`, `tools/check/src/ratchets/ratchets.test.ts`):**
   - Built `@arcward/web` (`pnpm --filter @arcward/web build`) on `origin/main@750a9a413` and measured `apps/web/dist`:
     - `initialHtmlAndPreloadGz`: **`87,122 B`** (**`4,878 B`** headroom under new `92,000 B` cap; `-45.4%` from `159,584 B` initial baseline)
     - `onboardingBootGz`: **`46,580 B`** (`onboarding-boot-CJPzUD1d.js`; `43,420 B` headroom under `90,000 B` cap)
   - Tightened `COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz` from `102_000` to **`92_000`** (`92,000 B` gz) and updated `ratchets.test.ts` ceiling assertion (`<= 92_000`).

2. **Public `/benchmarks` Snapshot & Budget Synchronization (`tools/bench/src/public-export/build.ts`, `inventory.ts`, `public-export.test.ts`, `docs/perf/public-benchmarks-snapshot.json`):**
   - Tightened `COLD_BOOT_BUDGETS.initialHtmlAndPreloadGz` in `build.ts` from `102_000` to **`92_000`**, updated `apps/web` `budgetLabel` in `inventory.ts` (`preload <= 92 kB gz`), and updated `public-export.test.ts` to assert `92_000`.
   - Appended the `2026-12-15` (`750a9a413`) milestone point (`initialHtmlAndPreloadGz: 87_122`, `onboardingBootGz: 46_580`) to `HISTORICAL_COLD_BOOT_POINTS`.
   - Ran full Node logic benchmarks (`CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json /tmp/logic-ledger-6339.json`) on `750a9a413`: **`32/32` suites passed (`512` tasks, `159` pairs, `0` parity failures)**:
     - `apps/web`: `render-boot closure (8 chunks)` `10.720 ms` (`sim-boot closure (8 chunks)` dropped to **`6.860 ms p50` / `6.872 ms mean`** post-#6318/#6351/#6362; `index eager closure (7 chunks)` `3.147 ms`)
     - `packages/audio` (`soundscape` `4096f`): `3,745.417 us` TS vs `209.417 us` WASM (**`17.885x`**)
     - `packages/noise` (`warp2Tile 65x65`): `656.667 us` (`pure-ts`, `0` WASM)
     - `packages/worldgen` (`alpine-fjord tile-L0`): `51.754 ms` TS vs `283.958 us` WASM (**`182.259x`**)
     - `packages/render` (`inscriptions.glyphAtlas 768x512`): `45.143 ms` TS vs `359.313 us` WASM (**`125.636x`**)
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` (`--commit 750a9a413 --generated-at 2026-12-15T02:18:53Z`) and verified `--check` + schema validator:
     - Size: **`48,567 B` raw** (`<= 65,536 B`), **`8,853 B` gzip** (`<= 16,384 B`)
     - Fleet: **`149` WASM modules** (`0` unbounded linear memories, `49` `v128` SIMD modules, `141` zero-import modules)
     - Coverage: **`21` subsystems** (`16/19 = 84.2%`), **`28` Apple Metal 3 GPU runs**, **`6` cold-boot timeline points**.

## Verification

- `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger /tmp/logic-ledger-6339.json --commit 750a9a413 --generated-at 2026-12-15T02:18:53Z --check`: `Snapshot OK (48567 B raw, 8853 B gz, 28 GPU runs, 21 subsystems)`.
- Stage 1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium): executed on refreshed head; awaiting `[chromium-slot]` for Stage 2 (`@arcward/tool-bench:test:browser`).

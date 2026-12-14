# Log: Ratchet Cold-Boot Budget & Fix `packages/noise` Pure-TS Catalog (#6304)

- **Issue:** #6304 (`perf`, `found`, `size-S`)
- **Branch:** `antigravity/perf-6304-ratchet-cold-boot-noise-catalog`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`979a5be32`)

## Summary of Changes

1. **Cold-Boot Gzip Budget Ratchet (`tools/check/src/ratchets/bundle-budget.ts`, `tools/check/src/ratchets/ratchets.test.ts`):**
   - Built `@arcward/web` on `origin/main@979a5be32` and measured `apps/web/dist`:
     - `initialHtmlAndPreloadGz`: **`95,800 B`** (`-15,251 B` vs prior `111,051 B` baseline; **`6,200 B`** headroom under `102,000 B` cap)
     - `onboardingBootGz`: **`46,239 B`** (`onboarding-boot-DFvWkBbA.js`; `43,761 B` headroom under `90,000 B` cap)
   - Tightened `COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz` from `115_000` to **`102_000`** (`102_000 B` gz) and added an explicit ratchet ceiling assertion in `ratchets.test.ts`.

2. **Fix Stale `packages/noise` Catalog & Batched Summary Selection (`tools/bench/src/public-export/inventory.ts`, `tools/bench/src/logic/compare.ts`, `tools/bench/src/public-export/logic-ledger.ts`, tests):**
   - Updated `SUBSYSTEM_CATALOG['packages/noise']` from stale pre-#5688 `wasm+ts-fallback` (`residentThreads: 6`) to `runtimeMode: 'pure-ts'`, `residentThreads: 0`, accurate `batch.ts` rationale, and `fbm2Tile 65x65 (batch.ts)` fallback.
   - Updated `buildSubsystemSummaries` (`compare.ts`) and `extractMeasuredSubsystemsFromLogicLedger` (`logic-ledger.ts`) so pure-TS packages prefer non-scalar batched/tile benchmarks over unbatched `scalar` comparison loops when both exist, surfacing `packages/noise` `warp2Tile 65x65` (`632.167 us`) instead of `ridged2 scalar 1024`.
   - Added unit coverage in `tools/bench/src/logic/logic.test.ts` and `tools/bench/src/public-export/public-export.test.ts`.

3. **Refresh `docs/perf/public-benchmarks-snapshot.json` (`tools/bench/src/public-export/build.ts`):**
   - Updated `COLD_BOOT_BUDGETS.initialHtmlAndPreloadGz` (`115_000 -> 102_000`) and updated the `2026-12-14` (`979a5be32`) timeline point to `95,800 B` initial / `46,239 B` onboarding.
   - Ran `CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json /tmp/logic-ledger.json` (`32/32` suites passed, `512` tasks, `159` pairs, `0` parity failures), regenerated `docs/perf/public-benchmarks-snapshot.json`, and verified with `--check`: **`48,185 B` raw** (`<= 65,536 B`), **`8,719 B` gz** (`<= 16,384 B`), `28` GPU runs, `21` subsystems, `149` WASM modules (`49` SIMD, `0` unbounded).

## Verification

- `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger /tmp/logic-ledger.json --commit 979a5be32 --check`: `Snapshot OK (48185 B raw, 8719 B gz, 28 GPU runs, 21 subsystems)`.
- Stage 1 strict off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium): recorded on Draft PR commit.

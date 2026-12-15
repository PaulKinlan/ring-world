# 2026-12-15 — Cap mobile worldgen worker count in `configureTier` (`Closes #6404`)

- **Branch:** `antigravity/perf-6404-mobile-gen-worker-cap` (base: `origin/main` `3b615ce4b`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `apps/web/src/mobile/quality/configure.ts`, `apps/web/src/mobile/quality/configure.test.ts`, `apps/web/src/mobile/quality/tier.browser.test.ts`, `docs/log/2026-12-15-perf-6404-mobile-gen-worker-cap.md`
- **Out of scope:** `apps/web/src/mobile/integration.browser.test.ts` (untouched)

## Problem (#5374)

`genWorkerCount(cores)` in `apps/web/src/app.ts` scales only on `navigator.hardwareConcurrency` (`Math.min(4, Math.max(1, safe - 3))`). On 6-core iPhones and 8-core Android devices, this spawns 3–4 concurrent worldgen Web Workers, each instantiating its own ~`23.31 MiB` of WASM linear memory (`69.9–93.2 MiB` total WASM pages) plus ~`1.1 MB` of JS chunks (`boot-worldgen` `432.6 KB`, `worldgen-boot` `409.3 KB`, `worldgen-shared` `267.8 KB` per worker on `origin/main@3b615ce4b`).

## Changes

- **`apps/web/src/mobile/quality/configure.ts`:**
  - Extended `TierEnv` with optional `deviceMemoryGb?: number`, `cores?: number`, and `screenMinPx?: number` (read safely in `browserTierEnv()` from `navigator.deviceMemory`, `navigator.hardwareConcurrency`, and `Math.min(window.screen.width, window.screen.height)`).
  - Exported `mobileGenWorkerCap(env, overrideQuality?)`:
    - Returns `undefined` for fine-pointer desktops (`!env.coarsePointer`, even when `?flags=mobile-quality-tier` is forced), when `overrideQuality === 'high'`, or when `?q=high` / `?q=ultra` is requested.
    - Returns `2` (`MOBILE_TABLET_GEN_WORKERS`) on high-RAM tablets (`screenMinPx >= 768 && deviceMemoryGb >= 6 && cores >= 6`).
    - Returns `1` (`MOBILE_PHONE_GEN_WORKERS`) on phones, `<= 4 GiB` devices, `< 6`-core devices, or environments where `deviceMemory` / `screenMinPx` is omitted (e.g., iOS Safari).
  - Updated `configureTier(boot, env)` to apply `boot.genWorkers ??= workerCap` when `workerCap !== undefined`, leaving explicit caller overrides untouched.
- **`apps/web/src/mobile/quality/configure.test.ts`:**
  - Added Node unit tests covering iPhone/Android phone profiles (`1` worker), low-RAM tablets (`1`), high-RAM tablets (`2`), `< 6`-core tablets (`1`), forced desktop `?flags=mobile-quality-tier` (`undefined`), `?q=high` / `?q=ultra` / `?q=low` / `?q=medium`, explicit `boot.quality = 'high'`, and `configureTier` `??=` preservation of explicit `boot.genWorkers`.
- **`apps/web/src/mobile/quality/tier.browser.test.ts`:**
  - Extended `configureTier` test assertions to verify `a.genWorkers === 1` on default mobile, `b.genWorkers === undefined` with `?q=high`, and `c.genWorkers === undefined` on forced fine-pointer desktop.

## Expected Impact (vs `origin/main@3b615ce4b` baseline)

| Profile | Before (`genWorkerCount`) | After (`configureTier` cap) | WASM Linear Memory Pages | JS Chunk Reduction |
| --- | --- | --- | --- | --- |
| 6-core phone (e.g., iOS) | `3` workers | `1` worker | `69.9 MiB` -> `23.3 MiB` (**`-46.6 MiB` / `-66.7%`**) | `-2.2 MB` across extra workers |
| 8-core phone / `<= 4 GiB` tablet | `4` workers | `1` worker | `93.2 MiB` -> `23.3 MiB` (**`-69.9 MiB` / `-75.0%`**) | `-3.3 MB` across extra workers |
| 8-core high-RAM tablet (`>= 768px`, `>= 6 GiB`) | `4` workers | `2` workers | `93.2 MiB` -> `46.6 MiB` (**`-46.6 MiB` / `-50.0%`**) | `-2.2 MB` across extra workers |
| Desktop (`coarsePointer: false`) / `?q=high\|ultra` | uncapped (`genWorkerCount`) | `undefined` (unchanged) | `0 B` delta | `0 B` delta |

## Verification

- `pnpm exec biome check --write apps/web/src/mobile/quality/configure.ts apps/web/src/mobile/quality/configure.test.ts apps/web/src/mobile/quality/tier.browser.test.ts`: passed (`Checked 3 files`).
- `pnpm --filter @arcward/web exec vitest run --project node src/mobile/quality/configure.test.ts src/app.test.ts`: passed (`2/2` files, `20/20` tests).
- Stage 1 off-GPU strict check (`pnpm check --strict --browser=none`) and Stage 2 full strict check (`pnpm check --strict` with default safe browser worker cap) tracked on `PR #6405`.

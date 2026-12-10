# Log: Unified Options Drawer Wave 2 — Graduated Core Controls, Field Exploration Pack (#2330) & Search/Filter

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon-high]` (`player-controller`)
- **Branch:** `antigravity/feat-options-drawer-wave2` (base `origin/main` `d3fb9b0ec`)
- **Decision / References:** `docs/decisions/2026-12-09-graduate-flags-to-core-with-options.md`, `Refs #2330`

## Summary of Changes

Strict 4-file scope (`0` edits to `packages/core`, `README.md`, `apps/web/src/flags/`, or `pnpm-lock.yaml`):

1. **[`apps/web/src/options-drawer/preferences.ts`](../../apps/web/src/options-drawer/preferences.ts)**
   - Preserved all Wave 1 exports and `arcward.options.v1` storage compatibility (`WAVE1_GRADUATED_CORE_FLAGS`, `resolveWave1BootFlags`, `resolveEffectiveOptionEnabled`, `buildOptionsReloadFlagList`, `loadOptionsPreferences`, `saveOptionsPreferences`, `normalizeOptionsPreferences`).
   - Added deeply frozen (`Object.freeze`) constants:
     - `WAVE2_GRADUATED_CORE_FLAGS` (`5`: `craft`, `field-guide`, `expedition-journal`, `ring-minimap`, `flight-autopilot`)
     - `WAVE3_GRADUATED_CORE_FLAGS` (`4`: `audio-ambience`, `audio-stings`, `field-journal`, `ring-thermals`)
     - `GRADUATED_CORE_FLAGS` (`15` combined Wave 1–3 graduated defaults)
     - `FIELD_EXPLORATION_PACK_FLAGS` (`10` `#2330` Field Exploration Pack tools: `waypoints`, `eclipse-watch`, `star-compass`, `biome-scanner`, `outpost-radio`, `thermal-radar`, `arch-lens`, `ring-codex`, `flythrough-tours`, `ambient-mixer`)
   - Expanded `OPTION_TOGGLE_CATALOG` to `47` frozen entries across all 4 categories (`world-visuals`: 9, `craft-exploration`: 27, `audio-captions`: 6, `hud-comfort`: 5), adding Wave 2/3 defaults, all 10 `#2330` tools with exact shortcuts, `echo-stones`, `models`, `audio-ambience`, `audio-stings`, `sound-mixer` (`Alt+Shift+4`), `perf-profiler` (`FPS & Perf HUD`, `Alt+Shift+O`), `four-tier-quality` (`4-Tier Quality Preset`), `sky-arch-beacons` (`U`), and `weather-precip`.
   - Added `resolveGraduatedBootFlags`, single-pass `countOptionsByCategory`, `buildFieldPackOverrides`, `isFieldPackFullyEnabled`, cached lowercase search haystacks (`SEARCH_HAYSTACK`), and frozen `__proto__`/`constructor`/`prototype`-safe `normalizeOptionsPreferences`.

2. **[`apps/web/src/options-drawer/boot.ts`](../../apps/web/src/options-drawer/boot.ts)**
   - Hydrates `resolveGraduatedBootFlags` on boot and in `resetDefaults()`, skipping flags already active in `app.flags` and honoring `no-<flag>` / `-<flag>` opt-outs and persisted `false` overrides.
   - Added `toggleFieldPack(enabled?: boolean): boolean` on `OptionsDrawerController`, header one-click **`Field Pack (All 10)`** (`data-role="field-pack-toggle"`) and **`Reset to Core Defaults`** (`data-role="reset-options"`) controls, and graceful handling of unregistered in-flight `#2330` modules (persisted cleanly without errors) plus reload-queueing when disabling externally boot-loaded flags.
   - Added live category count badges (`data-category-count`, `tabular-nums`, zero layout shift), empty-filter status row (`.aw-opt-empty`, `role="status"`), hiding quick sections while actively searching, descriptive toggle `aria-label` attributes, and `Escape` / `<dialog>` `cancel` clearing non-empty search text first before closing on the second `Escape`.
   - Preserved `#5106` CSS/a11y/Clean View/`prefers-reduced-motion`/`forced-colors`/refcounted `<style>`/idempotent `stop()` invariants (`0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`).

3. **[`apps/web/src/options-drawer/options-drawer.test.ts`](../../apps/web/src/options-drawer/options-drawer.test.ts)**
   - Preserved all existing Wave 1 tests (`0` removed/weakened assertions).
   - Added tests covering catalog `id`/`flag` uniqueness, deep-freeze immutability, live-vs-reload `configure === undefined` parity against `allFlags()`, `#8544` IP cleanliness (`0` external IP terms), `__proto__`/`constructor`/`prototype` normalization hardening, `resolveGraduatedBootFlags`, live category count badges, `Escape` clear-then-close flow, `Field Pack (All 10)` and `Reset to Core Defaults` actions, and Rule-9 `measureBudget` performance budget.

## Verification & Measurements

### Off-GPU Pre-Flight (on base `d3fb9b0ec`)
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` + `tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/web lint` (`biome check .`): **`913` files clean, `0` fixes**
- `pnpm --filter @arcward/web exec vitest run --project node src/options-drawer/options-drawer.test.ts --repeats 10`: **`6/6` tests passed across 10 repeats (`228 ms`)**
  - Rule-9 `measureBudget` (`filterOptionCatalog` + `countOptionsByCategory`, `400` iterations x `5` rounds): **`0.00307–0.00428 ms/call` normalised** (real budget `< 0.10 ms/call`, 10x CI cap `1.0 ms/call`)
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts`: **`3/3` passed (`4 ms`)**
- `pnpm check --browser=none`: **PASS in `13 s`** (`17/17` repo checks in `3.6 s`; `@arcward/web` `lint`, `typecheck`, `build` `2250` modules, `test:node` **`253/253` files / `1466/1466` tests** in `5.33 s`)
- Hygiene & `#8544` IP audit: `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`, `0` banned math/timer APIs, `0` external IP terms, `MT_RC=0` vs `origin/main` (`d3fb9b0ec`).

### Full `pnpm check` (GPU-Verified on Latest `origin/main` `f26f1862d`)
- Merged `origin/main` (`f26f1862d`, including all 10 `#2330` Field Exploration Pack tools and Wave 3 core graduation) into `antigravity/feat-options-drawer-wave2` -> merge commit `35e38ac19` (`0` `.ts` edits beyond Part-1 PASS `e2348bc31`).
- Ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (uncached):
  - **`pnpm check passed on 35e38ac19 in 44 s`**
  - `repo checks`: **`17/17` passed in `2.9 s`**
  - `typecheck, lint, Node tests, and build (affected)`: **passed in `9.9 s`** (`@arcward/web:lint` `945` files `0` fixes, `tsc --noEmit`, `@arcward/web:build` `2277` modules transformed, `@arcward/web:test:node` **`261 passed (261)` files / `1496 passed (1496)` tests**)
  - `browser tests (@arcward/web)`: **passed in `29.2 s`** (`chromium-isolated` **`91 passed (91)` files / `240 passed (240)` tests**; `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests**, pre-existing `skeleton-shared.browser.test.ts` copy-fallback skip).

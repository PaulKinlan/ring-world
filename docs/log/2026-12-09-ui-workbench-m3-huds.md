# 2026-12-09 — `ui-workbench-m3-m6` M3 Tabs 10–12 (`Fauna Guide`, `Weather HUD`, `Caves HUD`) & Completeness Guard (`#1837`)

- **Tool / Model:** `antigravity` (`gemini-flash-next`)
- **Issue:** `#1837` (refs `#1636` Fauna Guide, `#1660` Weather HUD, `#1710` Caves HUD)
- **Branch:** `antigravity/feat-ui-workbench-m3-huds`

## What Was Done

1. **Updated [m3-m6.html](../../packages/ui/workbench/m3-m6.html):**
   - Updated `<title>` to reflect all 12 showcase panels.
   - Switched layout to `display: flex; flex-direction: column` with `#m3-m6-bar` (`flex: 0 0 auto`) above `#ui` (`flex: 1 1 auto; min-height: 0`) over the fixed `#game` backdrop so wrapping 12 showcase tabs never obscures `#ui` corner areas.
2. **Upgraded [m3-m6.ts](../../packages/ui/workbench/m3-m6.ts) (`9 -> 12` tabs):**
   - Appended Tabs 10–12 (`fauna-guide` modal + pill, `weather-hud` inline, `caves-hud` inline) to `SHOWCASE_TABS` with `panelId`, `kind`, and `eventName` metadata.
   - Exported `SHOWCASE_TABS`, `WEATHER_SHOWCASE_SCENARIOS`, `CAVE_SHOWCASE_SCENARIOS`, `createInitialShowcaseStates()`, and `mountM3M6Showcase(doc)` cleanly so Node tests can import showcase definitions without browser DOM globals, while preserving automatic browser mount via `typeof document !== 'undefined'`.
   - Wired interactive showcase event round-trips for:
     - `FAUNA_GUIDE_ACTION_EVENT` (`select-species`, `track-herd`, `quiet-observe`, preserving open dialog state when triggered inside the dossier dialog).
     - `WEATHER_PRECIP_HUD_ACTION_EVENT` (`scan-front` cycling `watch`/`warning`/`calm` synoptic scenarios, `toggle-mute`).
     - `CAVES_HUD_ACTION_EVENT` (`ping-shaft` cycling `sinkhole`/`starwell`/`chamber`/`cavern-mouth` scenarios, `toggle-headlamp`).
3. **Updated [verify-m3-m6.mjs](../../packages/ui/workbench/verify-m3-m6.mjs):**
   - Updated expected showcase tab count from `9` to `12` (`INLINE_TABS` = `survival`, `building`, `weather-hud`, `caves-hud`), plus interactive action verification for `fauna-guide`, `weather-hud`, and `caves-hud`.
4. **Added [workbench-m3-m6.test.ts](../../packages/ui/src/workbench-m3-m6.test.ts):**
   - Pure-Node completeness test verifying all 12 tabs register unique IDs/labels/events matching `discoverPanels()`, all 12 initial payloads + weather/cave scenarios pass every normalizer & severity/hazard classifier, and `m3-m6.html`, `m3-m6.ts`, and `verify-m3-m6.mjs` stay aligned.

## Verification

- `pnpm --filter @arcward/ui lint`: `Checked 181 files in 93ms. No fixes applied.`
- `pnpm --filter @arcward/ui typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/ui exec vitest run --project node`: **`38/38` test files (`144/144` tests) PASS** (`src/workbench-m3-m6.test.ts`: `3/3` in `10ms`, `0` raw `performance.now()`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo run typecheck lint --affected`: **`4/4` tasks PASS** (`@arcward/ui`, `@arcward/web`, `989ms`)
- `pnpm --filter @arcward/web typecheck && pnpm --filter @arcward/web build`: PASS (`built in 706ms`)
- `cd packages/ui && node workbench/verify-m3-m6.mjs` (headless Chromium): **`PASS: 12/12 tabs verified in Chromium`** (`flag-hub, universe-chart, transit, script-decoder, survival, inventory, gear, building, a11y-settings, fauna-guide, weather-hud, caves-hud`; interactive Fauna Guide `quiet-observe`, Weather HUD `scan-front` -> `Rain Squall`, Caves HUD `ping-shaft` -> `-76 m`, Gear `repair-light-relay`, Building `select-part`, Bright Sky toggle; `0` console/page errors).

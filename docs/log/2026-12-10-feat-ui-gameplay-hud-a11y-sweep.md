# 2026-12-10 — Gameplay HUD Panels (`building`, `caves-hud`, `weather-hud`, `chord-arc`) Zero-`!important`, Forced-Colors, Clean View & `#3053`/`#3088` HUD-Yield Sweep

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-ui-gameplay-hud-a11y-sweep`
- **Scope:** `packages/ui/src/panels/{building,caves-hud,weather-hud,chord-arc}/{panel.ts,*.test.ts}` + `docs/log/2026-12-10-feat-ui-gameplay-hud-a11y-sweep.md` (`9` files; zero edits to `packages/core`, `packages/ui/src/{index,mount,style,types}.ts`, or `pnpm-lock.yaml`).

## What Changed

1. **`building/panel.ts` (`export const BUILDING_CSS`):**
   - Added complete 4-selector Clean View hide (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`) and all 6 equal-specificity `:where(body:has(...))` `#3053`/`#3088` progressive `max-height` tiers (`100dvh - 140px` .. `100dvh - 328px`) + `overflow-y: auto`.
   - Hardened `@media (forced-colors: active)` with unprefixed `button.aw-bld-*` parity, matching `:hover:not(:disabled)` and `[aria-pressed="true"]:hover:not(:disabled)` across all 5 button classes (`part`, `rotate`, `snap`, `place`, `remove`), `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`), and `.aw-bld-shelter` / `.aw-bld-shelter[data-sheltered="true"]` tokens.
2. **`caves-hud/panel.ts` (`export const CAVES_HUD_CSS`):**
   - Completed all 4 Clean View selectors and all 6 progressive `#3053`/`#3088` `max-height` tiers + `overflow-y: auto`.
   - Hardened `@media (forced-colors: active)` with `forced-color-adjust: auto`, `.aw-ch-meter` surface parity, `:hover:not(:disabled)`, `[aria-pressed="true"]:hover:not(:disabled)`, `:disabled` (`GrayText`, `opacity: 1`), and `outline-offset: 2px` on `:focus-visible`.
3. **`weather-hud/panel.ts` (`export const WEATHER_HUD_CSS`):**
   - Completed all 4 Clean View selectors and all 6 progressive `#3053`/`#3088` `max-height` tiers + `overflow-y: auto`.
   - Hardened `@media (forced-colors: active)` with `forced-color-adjust: auto`, `.aw-wh-meter` surface parity, `:hover:not(:disabled)`, `[aria-pressed="true"]:hover:not(:disabled)`, `:disabled` (`GrayText`, `opacity: 1`), and `outline-offset: 2px` on `:focus-visible`.
4. **`chord-arc/panel.ts` (`export const CHORD_ARC_CSS`):**
   - Completed all 4 Clean View selectors and all 6 progressive `#3053`/`#3088` `max-height` tiers + `overflow-y: auto`.
   - Hardened `@media (forced-colors: active)` with `forced-color-adjust: auto`, `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`), and `outline-offset: 2px` on `:focus-visible`.

## Full `packages/ui/src/panels/` Remaining Audit

- **Forced-colors coverage:** `100%` of panels with CSS stylesheets include `@media (forced-colors: active)`.
- **Remaining `!important` rules (after open PRs `#3483` & `#3497` merge):** only **6** small utility panels still contain `!important` inside `@media (prefers-reduced-motion: reduce)`: `controls-hint`, `errors`, `perf-hud`, `ring-picker`, `time`, and `touch-controls`. One follow-up sweep brings all 42 panels to literally `0` `!important` rules (`100.0%`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/ui/src/panels/{building,caves-hud,weather-hud,chord-arc}`: **20 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`building`, `caves-hud`, `weather-hud`, `chord-arc`): **4/4 files, 17/17 PASS (`267 ms`)**
- `@arcward/ui` real Chromium (`--project chromium-isolated`): **4/4 files, 11/11 PASS (`2.06 s`)**

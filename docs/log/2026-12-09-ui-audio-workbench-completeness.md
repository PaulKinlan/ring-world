# Log — `@arcward/ui` (39/39 Panels) & `@arcward/audio` (13/13 Engines) Workbench Completeness

**Tool / model:** `[antigravity gemini-flash-next]`  
**Date:** 2026-12-09  
**Branch:** `antigravity/test-ui-audio-workbench-completeness` (from `origin/main@8717e50b`)

## Summary

Completed 100% panel and audio engine coverage across the `@arcward/ui` and `@arcward/audio` developer workbenches together with automated completeness verification tests (`packages/ui/src/workbench.test.ts` and `packages/audio/src/workbench.test.ts`), while preserving the existing 12-tab M3–M6 UI showcase (`packages/ui/workbench/m3-m6.{html,ts}`, `verify-m3-m6.mjs`, `workbench-m3-m6.test.ts`) and keeping `packages/ui/src/panels/**`, `packages/ui/src/index.ts`, and all audio engine sources untouched.

## Changes Made

### 1. `@arcward/audio` Workbench (13/13 Engines Wired)
- Updated [packages/audio/workbench/index.html](../../packages/audio/workbench/index.html) and [packages/audio/workbench/main.ts](../../packages/audio/workbench/main.ts) to wire the 3 previously missing engines alongside the 10 existing engines + `startAudio`:
  - **`chimes`** (`startChimeAudio`, scale/material selectors for `CHIME_SCALES` / `CHIME_MATERIALS`, play chime burst / mute / teardown)
  - **`craft`** (`createCraftAudioController`, speed/altitude/boost/vacuum controls, tier selector, rumble trigger, teardown)
  - **`echo-stones`** (`createEchoStonePlayer`, timbre/cadence selectors for `ECHO_TIMBRES` / `ECHO_CADENCES`, proximity preview trigger, mute / teardown)
- Kept zero `.innerHTML` / HTML string sinks (`$`, `textContent` updates only).
- Extended [packages/audio/src/workbench.test.ts](../../packages/audio/src/workbench.test.ts) additively (preserving all original `#1844` M5-A Survival tests) to assert:
  - All 13 directories under `packages/audio/src/*/` (`ambience`, `building`, `chimes`, `craft`, `echo-stones`, `fauna`, `footsteps`, `soundscape`, `stings`, `survival`, `system-space`, `transit`, `weather`) + `startAudio` are wired into `workbench/main.ts` with zero `innerHTML`.
  - Every `$<...>('id')` selector in `workbench/main.ts` matches a unique `id="..."` in `workbench/index.html`, and every `CHIME_SCALES`, `CHIME_MATERIALS`, `ECHO_TIMBRES`, and `ECHO_CADENCES` option is present.

### 2. `@arcward/ui` Complete Workbench (39/39 Panels Wired)
- Added [packages/ui/workbench/all-panels.html](../../packages/ui/workbench/all-panels.html) and [packages/ui/workbench/all-panels.ts](../../packages/ui/workbench/all-panels.ts) covering all 39 panels returned by `discoverPanels()`:
  - **16 M1 / Core / Mobile / Explore panels** mounted via `mountUi(uiRoot, fakeApi(...))` with live survey, atlas snapshot, latest discovery, obs histograms/errors, craft state, `setCraftTier`, `?phone=1` toggle, and sky day/dawn/night contrast toggle.
  - **12 M3–M6 showcase panels** reused cleanly without fixture duplication via exported `emitShowcaseStates`, `createInitialShowcaseStates`, and `SHOWCASE_TABS` from [packages/ui/workbench/m3-m6.ts](../../packages/ui/workbench/m3-m6.ts) (mapping tab `'transit'` -> panel `'transit-ride'`). Added DOM element `#m3-m6-tabs` guard on `m3-m6.ts` auto-mount so importing `m3-m6.ts` never double-mounts when loaded by `all-panels.ts`.
  - **11 previously missing M2–M6 panels** (`artifacts`, `audio-captions`, `cairns`, `chord-arc`, `craft`, `echo-stones`, `field-journal`, `presence`, `survey-callouts`, `thermals`, `world-markings`) driven through a uniform dispatch table and typed event contracts + action-event status echo.
- Built `all-panels.html` with WCAG 2.2 AA styling (`prefers-reduced-motion`, `forced-colors: active`, `:focus-visible`, `>= 4.5:1` dark contrast, zero `innerHTML`).
- Added [packages/ui/src/workbench.test.ts](../../packages/ui/src/workbench.test.ts) (`0` raw `performance.now()`) verifying:
  - `discoverPanels()` discovers all 39/39 panel directories with valid area/order/mount exports.
  - `WORKBENCH_COVERED_PANEL_IDS` covers 100% of `discoverPanels()` across disjoint M1 (`16`), M3–M6 (`12`), and Extended (`11`) sets.
  - `m3-m6.ts` preserves all 12 `SHOWCASE_TABS` cleanly.
  - `all-panels.html` and TypeScript workbench scripts have required element IDs, accessibility media queries, and zero `.innerHTML` / `.outerHTML` / `.insertAdjacentHTML`.
  - `createExtendedPanelPayloads()` satisfies `normalizeChordDriveDetail`, `normalizeThermalDetail`, `isValidUiCairnPhrase`, and closed stamp/pigment vocabularies.

## Verification

- `pnpm --filter @arcward/ui lint` (`biome check .`, `187` files): PASS (`0` errors, `0` warnings)
- `pnpm --filter @arcward/ui typecheck`: PASS
- `pnpm --filter @arcward/ui exec vitest run --project node`: **42/42 files, 155/155 tests PASS** (`975ms`), including `workbench.test.ts` (`5/5`) and `workbench-m3-m6.test.ts` (`3/3`)
- `pnpm --filter @arcward/audio lint` (`biome check .`, `130` files): PASS (`0` errors, `0` warnings)
- `pnpm --filter @arcward/audio typecheck`: PASS
- `pnpm --filter @arcward/audio exec vitest run --project node`: **26/26 files, 166/166 tests PASS** (`3.23s`), including `workbench.test.ts` (`5/5`)
- `pnpm --filter @arcward/web build`: PASS (`1.18s`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)

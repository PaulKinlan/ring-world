# 2026-12-09 — `feat(audio/workbench)`: M5-A Survival AudioWorklet Audition Controls (`#1844`)

- **Agent:** `[antigravity gemini-flash-next]` (`@player-controller`)
- **Branch:** `antigravity/feat-audio-workbench-survival`
- **Issue:** `#1844`

## Summary

Added interactive M5-A Survival (`?flags=survival`, `#1679`) AudioWorklet audition controls to `packages/audio/workbench/{index.html,main.ts}`, completing 100% M1–M6 audio workbench coverage across all 9 subsystem sections, with zero edits to `packages/core`, `packages/audio/src/survival/**`, or `pnpm-lock.yaml`.

## Changes

- **`packages/audio/workbench/index.html`** & **`packages/audio/workbench/main.ts`**:
  - Added the `M5-A Survival (?flags=survival, #1679)` fieldset with active & pressurized-visor checkboxes, live sliders & `<output>` readouts for shelter enclosure (`srv-shelter`), thermal warmth (`srv-warmth`), physical exertion (`srv-exertion`), and oxygen reserve (`srv-oxygen`), sharing master air density (`dens`) and mono fold (`mono`).
  - Wired `startSurvivalAudio` lifecycle cleanly alongside `launchMode`, `ensureStandaloneControllers`, `write()`, `vol.oninput`, `teardownActive()`, abort cleanup, and `#stats` telemetry (`lastSurvivalCue`).
  - Added all 6 `SurvivalCueKind` trigger buttons (`visor-seal`, `pressurize`, `depressurize`, `shelter-warmth`, `stamina-recover`, `hypothermia-chime`) plus `Freezing vacuum` and `Warm sanctuary` presets.
- **`packages/audio/src/workbench.test.ts`**:
  - Verified all 9 M1–M6 workbench fieldsets, DOM element id cross-check across all `main.ts` queries, full `SurvivalAudioParams` / `SurvivalCueKind` coverage, and dormant `startSurvivalAudio({ active: false })` zero-worklet guarantee.

## Verification

- `pnpm exec biome check packages/audio/workbench/ packages/audio/src/workbench.test.ts docs/log/2026-12-09-audio-workbench-survival.md`: PASS (`0` issues)
- `pnpm --filter @arcward/audio run typecheck`: PASS
- `pnpm --filter @arcward/audio exec vitest run --project node`: **26/26 files, 162/162 tests PASS**
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo typecheck lint --affected`: **PASS**
- `pnpm --filter @arcward/web run build`: **PASS (`647 ms`)**

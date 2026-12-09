# Wave M4-C: `?flags=building` Live AudioWorklet & Shelter Acoustics Bridge (#1527)

- **Agent:** Antigravity (`gemini-flash-next`, `@render-trees`)
- **Date:** 2026-12-09
- **Issue:** #1527 (`Closes #1527`)
- **Upstream:** #1453 / PR #1455 (`@arcward/audio` `startBuildingAudio`, merged onto `origin/main` at `7634615d`)

## Summary

Wired Wave M4-C modular construction acoustics (`@arcward/audio` `startBuildingAudio`) and WCAG directional sound captions (`@arcward/ui` `AUDIO_SOUNDSCAPE_CUE_EVENT` + `BUILDING_AUDIO_CUE_EVENT`) cleanly into the lazy `?flags=building` runtime bridge (`apps/web/src/building/`):

1. **Zero default-page overhead (`?flags=building` only):** `apps/web/src/flags/building.ts` continues to dynamically import `../building/boot.ts` only when `?flags=building` is active (`0` bytes on bare `/`).
2. **Gesture-gated Web Audio lifecycle (`apps/web/src/building/audio.ts`):**
   - Defers `AudioContext` and `startBuildingAudio` initialization until the user's first `pointerdown`, `keydown`, or interactive HUD place/remove action (`pointerdown`/`keydown` listeners attach with `{ capture: true, passive: true }`).
   - Synchronizes smooth building acoustic parameters (`windStrength`, `shelterEnclosure`, `beaconWarmth`, `airDensity`, `mono`) whenever parts are loaded, placed, removed, or the active ring changes.
   - Enforces vacuum silence (`airDensity <= 0.005` -> `windStrength = 0` + DSP vacuum mute) and smooth sanctuary wind muffling (`shelterEnclosure: 1.0` when enclosed; gradual buildup before full enclosure).
   - Tears down active `BuildingAudioHandle`, closes any owned `AudioContext`, and detaches listeners cleanly on ring swap and `stop()`.
3. **Viewer-relative stereo panning & WCAG captions:**
   - Added seam-wrapped viewer-relative pan math (`computeBuildingPartPan`) matching `@arcward/audio` polarity (`cos(yaw) * du - sin(yaw) * ds`, normalized over `max(2, dist)`).
   - Dispatches `BUILDING_AUDIO_CUE_EVENT` (`arcward:building-audio-cue`) and `AUDIO_SOUNDSCAPE_CUE_EVENT` (`arcward:audio-soundscape-cue`) once per placement/removal action even before AudioWorklet activation or when Web Audio is unavailable.
   - Honors initial and live `a11y-settings` (`monoAudio` -> `params.mono`, `effectsGain` -> output volume `0.55 * effectsGain`).

## Files Changed

- `apps/web/src/building/types.ts` — exported `BUILDING_AUDIO_CUE_EVENT` and `@arcward/audio` type re-exports.
- `apps/web/src/building/audio.ts` — gesture-gated `createBuildingAudioBridge`, `computeBuildingPartPan`, `computeBuildingAcoustics`, `a11y-settings` listener, and caption dispatcher.
- `apps/web/src/building/boot.ts` — connected `createBuildingAudioBridge` into placement, removal, HUD action unlock, ring swap, and `stop()`.
- `apps/web/src/building/boot.test.ts` — added gesture-gating, shelter/beacon/a11y/vacuum acoustic routing, duplicate-free WCAG caption dispatch, ring-swap/stop teardown, and 512-part `measureBudget` tests (`0` raw `performance.now()`).

## Verification & Measurements (`antigravity/feat-web-building-audio-bridge`)

- `pnpm exec biome check --write apps/web/src/building/*.ts`: `Checked 4 files in 19ms. No fixes applied.` (`0` errors, `0` warnings).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`.
- `pnpm exec turbo typecheck lint --affected`: `4/4` tasks succeeded (`1.021s`; `@arcward/audio` 114 files + `@arcward/web` 293 files lint + tsc clean).
- `pnpm --filter @arcward/web build`: Vite production client build succeeded (`665` modules transformed).
- `pnpm --filter @arcward/web exec vitest run --project=node`: **`85/85` test files (`395/395` tests) passed** in `7.24s`:
  - `src/building/boot.test.ts`: `6/6` passed (`185ms`)
  - `packNow(512)`: **`0.0185 ms/call`** (raw `0.0185 ms`, factor `1.00`, budget `0.25 ms`, CI 10x limit `2.5 ms`)
  - `computeBuildingAcoustics(512)`: **`0.0043 ms/call`** (raw `0.0043 ms`, factor `1.00`, budget `0.25 ms`, CI 10x limit `2.5 ms`)
  - `src/flags/building.test.ts`: `3/3` passed

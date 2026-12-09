# Log: Wire `audio-system-space` AudioWorklet & WCAG captions into `?flags=system-space` (#1646)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1646` (follow-up from `#3952` after `PR #1419` landed M6 `?flags=system-space`)
- **Branch:** `antigravity/feat-web-system-space-audio`

## What Was Changed

1. **`apps/web/src/system-space/audio.ts`** — Added `createSystemSpaceAudioBridge`:
   - Lazily instantiates `@arcward/audio`'s `createSystemSpaceAudioController(null, ...)` (`#1457`) strictly on the first user gesture or non-`on-ring` flight state, guaranteeing zero Web Audio nodes or allocations while idle on the ring surface (`mode === 'on-ring'`).
   - Reuses a single preallocated `scratchSnapshot` object (`sync` / `a11ySub`) to avoid per-frame garbage in `stepFlight` and `sampleNow` (`0` allocations after activation).
   - Maps M6 phases to continuous synthesis & vacuum isolation (`rim-launch` magnetic rail acceleration + cabin fade, `whole-ring-reveal` orbital vacuum `airDensity = 0` & zero exterior sound, `system-space` return reentry triggering `plasma-entry` once per return flight, `dock-seal` on touchdown, and `gate-jump` chord on interstellar warp).
   - Subscribes to `arcward.a11y.v1` via `subscribeAudioA11yPreferences` (`monoAudio` + `effectsGain`) and forwards `@arcward/audio` cue events onto `AUDIO_CAPTIONS_CUE_EVENT` (`'arcward:audio-soundscape-cue'`) with directional captions (`kind`, `label`, `direction`, `pan`, `intensity`, `tsMs`).
   - Cleans up listeners, a11y subscription, and controller (`dispose()`) on `stop()`.

2. **`apps/web/src/system-space/boot.ts`** — Wired `audioBridge` into `attachSystemSpace` across `launchFromRimPort`, `returnToRimPort`, `stepFlight`, `jumpToSystem`, `onRingChange` (`onRingSwap`), and `stop`, plus optional `enableAudio` and `createAudioController` test injection hooks on `AttachSystemSpaceOptions`.

3. **`apps/web/src/system-space/audio.test.ts` & `apps/web/src/system-space/boot.test.ts`** — Added unit and integration tests covering zero-idle-allocation gating, gesture unlock, launch/vacuum/plasma-entry/dock-seal/gate-jump transitions, live `AUDIO_A11Y_CHANGE_EVENT` gain & `monoAudio` updates, directional `AUDIO_CAPTIONS_CUE_EVENT` dispatch, clean `stop()` teardown, and `sampleNow()` Rule-9 CPU budget preservation.

## Verification & Measurements

- `pnpm biome check .` (via `pnpm turbo typecheck lint --affected`): **PASS** (`318` files checked, `0` fixes)
- `pnpm --filter @arcward/web typecheck`: **PASS** (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- `pnpm --filter @arcward/web exec vitest run --project node src/system-space/ src/flags/system-space.test.ts`: **PASS (`3/3` files, `8/8` tests)**:
  - `src/system-space/audio.test.ts`: `1/1` (`4 ms`)
  - `src/flags/system-space.test.ts`: `3/3` (`2 ms`)
  - `src/system-space/boot.test.ts`: `4/4` (`150 ms`; `sampleNow = 1.20 us`, `factor = 1.00`, budget `100 us`, Rule-9 CI cap `< 1.0 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/system-space.browser.test.ts`: **PASS (`1/1`, `264 ms` test / `1.79 s` total)** with headless Chromium `AudioContext`
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo typecheck lint --affected`: **PASS (`2/2`, `1.089 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`702 modules`, `572 ms`)**

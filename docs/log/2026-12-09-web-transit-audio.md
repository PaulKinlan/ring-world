# Log: Wire `audio-transit` AudioWorklet, `arcward.a11y.v1` sync & WCAG captions into `?flags=transit` (#1664)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1664` (follow-up from `#4011` after `PR #1607` `audio-transit` merged onto `main`)
- **Branch:** `antigravity/feat-web-transit-audio`

## What Was Changed

1. **`apps/web/src/transit/audio.ts`** — Added `createTransitAudioBridge`:
   - Strictly gesture-gated (`pointerdown` / `keydown`) lazy `AudioContext` initialization and dormant `startTransitAudio(ctx, { active: false, ... })` handle construction from `@arcward/audio` (`#1607`) — zero `AudioContext` or `AudioWorkletNode` allocations on bare `/` or while idle above ground.
   - Reuses preallocated `scratchSnapshot`, `scratchRide`, and `scratchStation` objects so `syncRide` and `syncIdle` emit zero per-frame garbage during `tick()`.
   - Maps `@arcward/worldgen` `TransitStation.kind` (`surface-hub` / `buried-undercroft` / `rim-terminal`) to `@arcward/audio` `TransitStationAudioKind` (`surface-halt` / `undercroft-vault` / `rim-wall-terminal`), maps `UiTransitDirection` `'antispin'` to `'anti-spinward'` and directional stereo panning (`[-0.35, +0.35]`), and computes altitude-attenuated air density via `airDensityScale` + `DEFAULT_AIR_THICKNESS_M` so orbital rim-express flights taper into exact vacuum silence.
   - Fires single-shot `departure-chime` (plus `rim-express` shimmer for rim terminals), one-shot `tunnel-entry` upon subterranean crossing (`altitudeM <= -2.5 m`), `arrival-chime`, and walking-proximity `station-beacon` cues, forwarding every cue onto both `TRANSIT_AUDIO_CUE_EVENT` and `AUDIO_CAPTIONS_CUE_EVENT` (`'arcward:audio-soundscape-cue'`) with directional captions (`left` / `center` / `right`).
   - Subscribes to live `arcward.a11y.v1` accessibility preferences (`monoAudio` + `effectsGain`) via `subscribeAudioA11yPreferences` and cleanly stops worklets + closes owned `AudioContext` on `stop()`.

2. **`apps/web/src/transit/boot.ts`** — Wired `audioBridge` into `attachTransitBoot` across `board-route`, `tick`, `completeRide`, `abort-ride`, proximity `discoverStationsAround` (`!force && !ride`), `onRingChange` (`onRingSwap`), and `stop`, plus optional test hooks (`enableAudio`, `createAudioContext`, `createAudioHandle`).

3. **`apps/web/src/transit/audio.test.ts` & `apps/web/src/transit/transit.test.ts`** — Verified worldgen-to-audio station mapping, vacuum air-density attenuation, gesture gating, Rim Express / subterranean tunnel / caption / live `AUDIO_A11Y_CHANGE_EVENT` integration, `attachTransitBoot` end-to-end audio lifecycle, and `transit-boot-poll` CPU budget preservation.

## Verification & Measurements

- `pnpm biome check .` (via `pnpm turbo typecheck lint --affected`): **PASS** (`@arcward/web` `324/324`, `@arcward/audio` `122/122`, `@arcward/render` `446/446`, `0` fixes)
- `pnpm --filter @arcward/web typecheck`: **PASS** (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- `pnpm --filter @arcward/web exec vitest run --project node src/transit/ src/flags/transit.test.ts`: **PASS (`3/3` files, `13/13` tests)**:
  - `src/flags/transit.test.ts`: `3/3` (`44 ms`)
  - `src/transit/audio.test.ts`: `2/2` (`5 ms`)
  - `src/transit/transit.test.ts`: `8/8` (`1.29 s`; `transit-boot-poll = 0.0112 ms`, `factor = 1.00`, budget `0.15 ms`, Rule-9 CI cap `< 1.5 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/transit.browser.test.ts`: **PASS (`1/1`, `465 ms` test / `2.51 s` total)** with headless Chromium `AudioContext`
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo typecheck lint --affected`: **PASS (`6/6`, `1.378 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`820 ms`)**

# 2026-12-09 — Wire Live `beacon-chimes` into `?flags=audio-director` (`apps/web/src/audio-director/`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-audio-director-beacons`
**Scope:** `apps/web/src/audio-director/{types,boot,audio-director.test}.ts`, `docs/log/2026-12-09-feat-web-audio-director-beacons.md`

## What Was Built

Wired `@arcward/audio`'s spatial `startBeaconChimes` (`#2766`, `arcward-beacon-chimes`, 4-voice pentatonic harmonic landmark/portal/cairn/station resonance synthesizer) directly into `apps/web/src/audio-director/` (`?flags=audio-director`), keeping `apps/web/src/flags/audio-director.ts` 100% cold-boot-diet safe:

- **`apps/web/src/audio-director/types.ts`**:
  - Added `AUDIO_DIRECTOR_BEACON_BASE_GAIN` (`0.52`), `AUDIO_DIRECTOR_BEACON_CELL_M` (`600 m`), `AudioDirectorBeaconStatus`, `BeaconLandmarkCandidate`, `BuildBeaconChimeParamsInput`, `isWorldSInOptionBWindow`, `generateDeterministicBeaconCandidates`, `resolveNearbyBeaconChimeSources`, `buildBeaconChimeParams`, and `resolveAudioDirectorBeaconStatus`.
  - Additive `beacons: AudioDirectorBeaconStatus` on `AudioDirectorStatus` and `beacons: BeaconChimesHandle | null` on `AudioDirectorController`.
  - Deterministic wrap-safe nearby landmark/cairn/portal grid + O'Neill closed-cylinder elevated zero-G axial-hub docks (`h >= 0.45 * R`), strictly excluding surface landmarks on Option B glass window strips (`ends === 'caps' && bands >= 2`, handling both even `6` and odd `3` band counts), computing wrap-safe `deltaPosS` distances, camera-relative stereo azimuth (`atan2(right, fwd)` matching `acousticCueToCaptionDetail`), gentle flyby Doppler `radialVelocityMps` (`< 0` approaching, `> 0` receding, `-0`-safe), and strict airless `density <= 0.02` vacuum silence (`airDensity = 0`, `sources = []`).
- **`apps/web/src/audio-director/boot.ts`**:
  - Connects `startBeaconChimes(ctx, director.categoryInput('ui') ?? director.masterOutput ?? null, { initialParams })` lazily on `unlock()` (graceful fallback on missing `AudioWorklet` or rejected `ready`, never closing shared `AudioContext`).
  - Keys `baseRootHz` directly from `music.profile.rootHz` (clamped `[110, 440] Hz`) so nearby beacon resonance harmonizes with the active ring's procedural soundtrack.
  - Tracks wrap-safe live listener velocity `(velS, velU, velH)` in `onView` (zeroing velocity on teleport jumps `> 500 m`, stale `dtS > 2.0`, and `onRingChange`), synchronizes `a11y-settings` (`monoAudio`, `uiGain`, `reducedMotion`) and master mute, resets `beaconsHandle.reset()` on `onRingChange`, and tears down cleanly in idempotent `stop()`.
- **`apps/web/src/audio-director/audio-director.test.ts`**:
  - Added comprehensive unit & integration tests pinning wrap-safe `s = 0 / C` seam distance, camera-relative azimuth turns, approaching/receding flyby Doppler, teleport velocity zeroing, odd/even Option B window-strip exclusion vs axial-dock allowance, `bigint` `RingSpec.seed` determinism, airless silence, `ui` bus routing, `a11y-settings` / mute sync, ring-swap reset, idempotent `stop()` without closing caller `ctx`, and graceful `ready` rejection fallback.

## Verification

- `./node_modules/.bin/biome check apps/web/src/audio-director/`: PASS (`3` files, `0` issues).
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: PASS (`0` errors).
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-director/audio-director.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: PASS (`4/4` files, `21/21` tests).
- `./node_modules/.bin/vite build apps/web`: PASS.
- `node tools/check/src/cli.ts`: PASS (`16/16`).

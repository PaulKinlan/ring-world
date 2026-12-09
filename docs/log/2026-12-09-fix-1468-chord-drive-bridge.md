# 2026-12-09 — Fix `?flags=chord-drive` craft/audio telemetry bridge, ring-swap reset, idle Flycycle FX preservation, and mid-flight `KeyG` guard (`Closes #1468, Refs #331`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-craft`)
- **Issue:** Closes `#1468` (`Refs #331`)

## What changed
- **`apps/web/src/chord-drive/boot.ts`:**
  - Published live Chord Drive flight telemetry (`speedMps`, `velS/U/H`, `altAglM`, `airDensity`, `effectiveG`, `boostActive`) via `publishCraftTelemetry(app, telemetry)` inside `syncRenderCraftFx(true)` (with a `publishingChordTelemetry` re-entrancy guard on `offCraftTelemetry`), feeding `?flags=audio-soundscape`, `?flags=craft` audio (`attachCraftAudio`), and `[data-panel="craft"]` HUD during pulse climb, weightless vacuum coast, and Mach re-entry flare without double-sending `setCraftState` to `app.render` when the craft bridge is registered.
  - Tracked `renderFxOwned` so `syncRenderCraftFx(false)` only resets render state and clears cached telemetry (`clearCraftTelemetry`) when Chord Drive actually claimed it — preventing idle `stop()` from wiping out an active Flycycle's cockpit/hull render state.
  - Restored `setMode: 'walk'` and `setCraftTier: 'ship'` in `stop()` if torn down mid-flight while `?flags=craft` was piloting a Ship, so sim is never left stuck in `mode: 'fly'`.
  - Reset `currentSimMode`, `latestCraftTier`, `latestCraftVelS/U/H`, and `latestCraftEffectiveG` on `onRingChange` and guarded velocity finiteness in `engage()`.
  - Called `ke.preventDefault()` on `KeyG` while `isInActiveFlight()` so pressing `G` mid-flight never falls through to `mount.ts` and dismounts the Ship.
- **`apps/web/src/chord-drive/chord-drive.test.ts`:**
  - Added deterministic regression assertions covering idle Flycycle preservation on `stop()`, single `setCraftState` + live subscriber broadcast during flight, mid-flight `KeyG` `preventDefault()`, ring-swap craft state & cache reset, and mid-flight `stop()` sim mode restoration.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`)
- `@arcward/web` `typecheck` (browser + node) & `biome check .` (`262` files, `0` issues): PASS
- `@arcward/web` Node Vitest (`src/chord-drive/chord-drive.test.ts`, `src/flags/chord-drive.test.ts`, `src/craft/{craft,soundscape-bridge}.test.ts`): **4/4 files, 14/14 tests PASS** (`sampleNow = 0.00040 ms/call` normalised vs `0.05 ms` budget)
- `@arcward/web` Chromium isolated (`src/flags/chord-drive.browser.test.ts`): **1/1 file, 2/2 tests PASS** (`1.72 s`)

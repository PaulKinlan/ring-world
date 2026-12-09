# 2026-12-09 — Live craft telemetry bridge into `?flags=audio-soundscape` (`Refs #331`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-craft`)
- **Task:** `Refs #331` (M2 Tiered Craft & Exploration — live craft slipstream, vacuum silence, Flycycle water-skim, and mounted-footstep grounding inside `?flags=audio-soundscape`)

## What changed
- **`apps/web/src/craft/bridge.ts` & `apps/web/src/craft/controller.ts`:**
  - Exported `readLatestCraftTelemetry(app)` and `clearCraftTelemetry(app)` from the zero-dependency craft bridge WeakMap so `?flags=audio-soundscape` reads live sim craft telemetry in O(1) without pulling craft controllers or sim modules into the boot bundle.
  - Cleared cached craft telemetry on `onRingChange`, `resetCraftRenderState`, and `controller.stop()` so ring swaps or `?flags=craft` teardown never leave stale craft state visible to soundscape audio.
- **`apps/web/src/craft/soundscape-bridge.ts`:**
  - Added pure, zero-allocation `resolveCraftSoundscape(input)` mapping live `CraftTelemetry` (`suit`, `flycycle`, `ship`) into:
    - authoritative `speedMps` & `horizontalSpeedMps` (immune to floating-origin tile rebase dropouts in finite-differenced pose speed);
    - tier- and boost-shaped `craftAirspeed` with smooth exospheric density/lid taper dropping strictly to exact `0` in vacuum (`airDensity <= 0.001` or `heightM >= airThicknessM`), preventing bogus `"High-speed slipstream"` WCAG captions in space;
    - Flycycle over-water skim spray coupling (`waterSkimProximity`, `waterSkimFlow`) below `8 m` AGL above `12 m/s` (silent in vacuum);
    - authoritative footstep grounding (`groundedOverride` + `resetFootstepCadence`) eliminating phantom walking footsteps while hovering on a Flycycle (`altAglM <= 2.6 m`) or seated in a Ship, keeping cadence cleanly reset until dismount so dismounting never triggers a false landing thud, and using exact sim `craft.grounded` during Suit Jet-Dash.
- **`apps/web/src/flags/audio-soundscape.ts`:**
  - Wired `readLatestCraftTelemetry(app)` and `resolveCraftSoundscape(...)` into `computeSoundscapeSnapshotParams` and the 10 Hz `syncFromPose` loop (`handle.setMotion`, `patch`, WCAG cues, and `footstepHandle` cadence).
- **Tests:**
  - Added `apps/web/src/craft/soundscape-bridge.test.ts` (5 unit tests covering fallback, Flycycle boost + water-skim, vacuum/exosphere silence, Suit grounded/dash, and NaN guards).
  - Extended `apps/web/src/craft/craft.test.ts` (cache read/clear across ring swap and controller teardown) and `apps/web/src/flags/audio-soundscape.test.ts` (end-to-end live craft -> soundscape slipstream, vacuum caption silence, mounted footstep suppression, and clean dismount resume).

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/web` `typecheck` (browser + node) & `biome check .` (`250` files, `0` issues): PASS
- `@arcward/web` `vite build`: PASS (`776 ms`)
- `@arcward/web` Node Vitest (`src/craft/{craft,audio,soundscape-bridge}.test.ts`, `src/flags/audio-soundscape.test.ts`, `src/audio/world-probe.test.ts`): **5/5 files, 21/21 tests PASS** (`world-probe` `0.0953 ms`/poll vs `< 0.5 ms` budget)
- `@arcward/web` Chromium isolated (`src/flags/{craft,audio-soundscape}.browser.test.ts`): **2/2 files, 3/3 tests PASS** (`3.23 s`)

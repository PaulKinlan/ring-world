# 2026-12-10 — 23rd Procedural AudioWorklet `shelter-hearth` (`arcward-shelter-hearth`, M5 Modular Shelter Interior & Timber Hearth)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-audio-shelter-hearth`

## What changed
Adds the **23rd registered procedural AudioWorkletProcessor** (`arcward-shelter-hearth`) for M5 Opt-In Survival & Modular Shelter Interior Acoustics strictly inside `packages/audio/src/shelter-hearth/{types,engine,worklet,start,public,shelter-hearth.test}.ts` + additive registration in `packages/audio/src/{index.ts,worklets.test.ts,workbench.test.ts}` (zero edits to `packages/core`, `apps/`, existing WASM worklets, or `pnpm-lock.yaml`):

1. **4 Procedural M5 Shelter Interior Layers (`ShelterHearthEngine`):**
   - **Crackling Timber Hearth & Warm Embers:** warm low-pass ember bed + dual-tone hearth warmth + fixed 6-voice zero-alloc stochastic ember-snap pool (`1.45–4.2 kHz`, `6–22 ms` decay) + `triggerEmberPop(strength, pan)`.
   - **Muffled Exterior Storm & Wind Occlusion:** stereo TPT SVF low-pass exterior wind/rain drum whose cutoff tightens smoothly from `620 Hz -> 160 Hz` as `enclosure` increases `0 -> 1` (strictly `0` in vacuum even inside a pressurized dome!).
   - **Structural Timber / Composite / Stone Settling Creaks:** slow material-weighted thermal/wind settling creaks (`timber > composite > stone`).
   - **Shelter Beacon Lantern Resonance:** gentle harmonic fifth hum when `beaconLit: true`.
2. **Vacuum Honesty & DSP Hygiene:**
   - Pressurized dome (`pressurized: true`) in vacuum retains cozy interior hearth & beacon while enforcing exact `0` exterior storm; unpressurized vacuum, outdoors (`enclosure <= 0.02`), wrecked hulks, submerged shelters, and O'Neill Option B even (`6`) & odd (`3`) glass strips hit the exact `0.0000` silent fast-path.
   - `45 ms` de-zippering, `flushDenormal`, C1 soft-knee limiter, `monoAudio`, WCAG `reducedMotion`, `bigint`-safe `normalizeShelterHearthSeed`, `AudioDirector`-compatible `startShelterHearth` (evicts rejected `addModule`, cleans up on `connect()` throw, resolves pending `statsWaiters` on idempotent `stop()`, never closes caller `ctx`), registered **23/23** in `worklets.test.ts`.

## Measurements & Checks
- `./node_modules/.bin/biome check` (`9` files): **0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- Full `@arcward/audio` Node Vitest: **58/58 files, 346/346 PASS (`5.17 s`, `23/23` AudioWorklets)**
- **Rule-9 CPU (`measureBudget`):** `raw = 0.0244 ms`, `normalised = 0.0244 ms` (`factor = 1.00`, `2x` under `< 0.05 ms` real budget!)
- `node tools/check/src/cli.ts`: **0 errors across all our files** (only pre-existing unrelated `upper-sprites/pass.ts` on base).

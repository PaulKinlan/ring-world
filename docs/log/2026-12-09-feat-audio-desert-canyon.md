# 22nd Procedural AudioWorklet — Arid Canyon, Singing Dunes & Salt-Flat Acoustics (`packages/audio/src/desert-canyon/`, `arcward-desert-canyon`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/feat-audio-desert-canyon`
- **Scope:** Strictly inside `packages/audio/src/desert-canyon/{types,engine,worklet,start,public,desert-canyon.test}.ts` + additive registration in `packages/audio/src/{index.ts,worklets.test.ts,workbench.test.ts}` + this log file (zero edits to `packages/core`, `apps/`, other worklets, or `pnpm-lock.yaml`).

## What changed

1. **4 Procedural Arid Acoustic Layers (`DesertCanyonEngine` / `arcward-desert-canyon`):**
   - **Singing Sand Dune Booming Resonance (`65–105 Hz`):** warm dual-harmonic geophysical dune hum on `desert-dunes-v1` with stereo decorrelation and wind-modulated swell.
   - **Canyon & Hoodoo Aeolian Rock-Slot Whistle:** gentle dual resonant 2-pole SVF bandpass gorge flutes (`canyon-rift-v1`, `mesa-buttes-v1`, `badlands-hoodoos-v1`) with calm harmonic drift.
   - **Salt-Flat Thermal Crust Crackle:** fixed-pool (`max 6` voices, zero per-block allocations) stochastic crystalline thermal-expansion micro-ticks (`2.1–4.7 kHz`, `4–15 ms` decay) on `salt-flats-v1` (+ light sun-baked shale ticks on badlands/mesas), plus manual `triggerCrackle(strength, pan)` hook.
   - **Near-Ground Sand-Saltation Whisper (`< 80 m` AGL):** wind-modulated high-band granular whisper smoothly attenuating to exact `0` at `>= 80 m` AGL.
2. **Strict Gating & DSP Hygiene (`types.ts`, `engine.ts`, `worklet.ts`, `start.ts`):**
   - Biome-gated (`'dune-rich'`, `'canyon-rich'`, `'salar-rich'`, `'inactive'` exact `0` on lush, ocean, glacial, volcanic, and temperate worlds).
   - O'Neill Option B glass window-strip suppression normalizing even (`6`) & odd (`3`) bands identically to `3L+3W` (`isDesertCanyonInOptionBWindow`).
   - Strict `0.0000` silent fast-path on airless `density <= 0.02`, `wrecked`, `submerged`, `AGL >= 1,400 m`, `inOptionBWindow`, `biomeMode === 'inactive'`, and `gain <= 0`.
   - Deterministic `bigint`-safe `normalizeDesertCanyonSeed` + `xorshift32` PRNG, `45 ms` de-zippering, `flushDenormal`, C1 soft-knee limiter, `monoAudio` fold-down, WCAG `reducedMotion` calm mode, and `AudioDirector`-compatible `startDesertCanyon(ctx, destination, opts)` (never closes caller `ctx`, evicts rejected `addModule` from `WeakMap`, cleans up on `connect()` throw, resolves pending `statsWaiters` on idempotent `stop()`).
   - Registered **22/22** AudioWorkletProcessors in `packages/audio/src/worklets.test.ts` and exported cleanly via `exports-cli.ts`.

## Checks & measurements

- `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio` — exports synced cleanly.
- `./node_modules/.bin/biome check packages/audio/src/desert-canyon/ packages/audio/src/index.ts packages/audio/src/worklets.test.ts packages/audio/src/workbench.test.ts` — 9 files checked, 0 issues.
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` — 0 errors.
- `./node_modules/.bin/vitest run --root packages/audio --project node` — **57/57 files, 343/343 tests PASS (`6.08 s`, `22/22` AudioWorklets registered)**.
- **Rule-9 CPU budget (`measureBudget`, 128-frame stereo quantum @ 48 kHz, all 4 layers + crackle voices active):** `raw = 0.0153 ms`, `normalised = 0.0153 ms` (`factor = 1.00`, over `3x` under `< 0.05 ms` real budget / `0.50 ms` Rule-9 CI guard).
- `node tools/check/src/cli.ts` — `16/16` repo invariants PASS.

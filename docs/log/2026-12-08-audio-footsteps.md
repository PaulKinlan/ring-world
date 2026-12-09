# 2026-12-08 — M2 Procedural Material-Aware Footsteps & Ground-Impact Acoustics (`#1172` PR 1/2)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-1172-audio-footsteps`
**Issue:** `Refs #1172`

## What was done

Implemented zero-allocation procedural material-aware footstep and ground-impact synthesis in `@arcward/audio` (`packages/audio/src/footsteps/**` + additive re-exports in `packages/audio/src/index.ts`), fulfilling `docs/design/25-audio.md` #2 (*"Say what the ground is. Footsteps, digging and impacts follow the material: sand, rock, metal of the builders, the smooth foundation"*):

- `packages/audio/src/footsteps/types.ts`: 7 surface material profiles (`grass`, `sand`, `rock`, `snow`, `water`, `foundation`, `metal`), `FootstepKind` (`step` | `land`), `FootstepParams` sanitization, and pure deterministic `createFootstepCadence()` + `advanceFootstepCadence()` stride-distance and touchdown-impact detector with alternating `±0.14` L/R stride pan.
- `packages/audio/src/footsteps/voice.ts`: `FootstepVoice` pre-allocated 4-slot polyphonic modal + filtered-noise grain synthesizer (soft heel thump, granular crunch modulation for sand/snow, mineral click for rock, wideband splash + rising bubble pitch-chirp for shallow water, damped ceramic/alloy modes for Ringworld scrith foundation, inharmonic ringing modes for builder metal). Soft-limited to `[-0.85, 0.85]`, exact `0` silence in vacuum or muted, bit-identical `mono` collapse, strict denormal/NaN guards.
- `packages/audio/src/footsteps/{protocol,worklet,start}.ts`: `'arcward-footsteps'` `AudioWorkletProcessor` + `startFootstepAudio(ctx, opts?)` with idempotent `safeTeardownWorklet` teardown, `trigger()`, `setParams()`, `setVolume()`, `stats()`, and `stop()`.
- `packages/audio/src/footsteps/{footsteps.test.ts,start.browser.test.ts}`: Unit, spectral-differentiation, cadence, teardown, `@arcward/perfkit` `measureBudget` CPU budget, and Chromium `OfflineAudioContext` + live `AudioContext` AudioWorklet tests.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/audio typecheck`: PASS
- `pnpm --filter @arcward/audio lint`: PASS (`69 files`, 0 issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/footsteps/footsteps.test.ts`: **5/5 PASS**
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/footsteps/start.browser.test.ts`: **2/2 PASS**
- **CPU budget (`@arcward/perfkit` `measureBudget`, 4 simultaneous active slots, 128 frames @ 48 kHz, budget `< 0.10 ms`):**
  - `0.0391 ms` raw / `0.0391 ms` normalised (`factor=1.00`, `~2.5x` under budget)

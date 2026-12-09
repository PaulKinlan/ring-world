# 2026-12-09 — Feat: Procedural Supersonic Mach N-Wave Boom, Boost Overdrive & Flycycle Ion-Choir (`packages/audio/src/maneuver-audio/`)

- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Branch:** `antigravity/feat-audio-sonic-boom-and-flycycle-choir` (rebased onto `origin/main` `5fb4bdab`, IP-scrubbed `#8544`)

## Implementation

1. **`packages/audio/src/maneuver-audio/types.ts`**
   - Defined `ManeuverAudioInput`, `ManeuverAudioState`, `ManeuverAudioParams`, `ManeuverAudioEngineOptions`, `ManeuverAudioStats`, zero-alloc scratch constructors (`createManeuverAudioState`, `createEmptyManeuverAudioParams`), and physical/psychoacoustic constants (`MANEUVER_MACH_BOOM_TRIGGER = 1.02`, `MANEUVER_MACH_BOOM_REARM = 0.90`, `MANEUVER_BOOM_COOLDOWN_S = 1.25`, `MANEUVER_TRANSONIC_START_MACH = 0.85`, `MANEUVER_TRANSONIC_END_MACH = 1.05`, `MANEUVER_FLYCYCLE_MAX_RANGE_M = 450`, `MANEUVER_FLYCYCLE_BASE_FREQ_HZ = 293.6648`).
2. **`packages/audio/src/maneuver-audio/params.ts`**
   - Implemented deterministic zero-allocation `computeManeuverAudioParamsInto(input, state, out)` and stateless convenience wrapper `computeManeuverAudioParams(input, state?)`:
     - **Supersonic Mach N-Wave Boom & Transonic Swell:** triggers once upon crossing `Mach >= 1.02` (from `mach` or derived `speedMps / speedOfSoundMps`) with hysteresis re-arm strictly at `Mach <= 0.90` plus `1.25 s` cooldown so transonic hover never chatters; smooth `0.85..1.05` transonic cabin pressure rumble bell peaking at `Mach 0.98`; strict vacuum silence when `airDensity <= 0.01`.
     - **Boost Overdrive Turbine Afterburner & Barrel-Roll / Slingshot Whoosh:** resonant bandpass turbine harmonic lift + Q sharpening during boost/overdrive, plus stereo Doppler pan whoosh for barrel-roll evade (`barrelRollRate` / `barrelRollActive`) and thermal slingshot bursts (`slingshotIntensity`).
     - **Flycycle Patrol Harmonic Ion-Choir:** inverse-distance attenuated, Doppler-shifted dual-detuned crystalline hum (`nearestRiderDistM`, `closingSpeedMps`, `riderCount`, `riderAzimuthPan`), strictly gated to `0` gain when distant (`>= 450 m`), `riderCount === 0`, `paused`, `muted`, or under WCAG `reducedMotion` calm mode.
     - All gains (`[0, 1]`), frequencies (`[20, 18000]` Hz), Q, and pans (`[-1, 1]`) are strictly finite-clamped (`NaN`/`±Infinity`/nullish inputs collapse to safe silent defaults).
3. **`packages/audio/src/maneuver-audio/engine.ts`**
   - Implemented `ManeuverAudioEngine` & `createManeuverAudioEngine` pre-allocating the entire WebAudio graph once at construction (persistent N-wave double-impulse sub oscillator + filter + gain, looping deterministic xorshift32 noise buffer shared by air-crack burst and stereo Doppler whoosh voices, transonic rumble oscillator, dual-oscillator resonant turbine afterburner, dual-detuned crystalline ion-choir + stereo panner, and master gain bus) so `update()` performs **0 per-frame allocations** even on sonic boom frames.
   - Schedules the bow-shock / dip / tail-shock N-wave double-impulse + pitch drop + air-crack envelope on supersonic crossings, handles minimal contexts lacking `createStereoPanner` / `createBuffer`, and implements idempotent `dispose()` stopping every oscillator/source and disconnecting every owned node cleanly.
4. **`packages/audio/src/maneuver-audio/public.ts`, `packages/audio/src/index.ts`, & `packages/audio/src/workbench.test.ts`**
   - Exported public surface via `public.ts`, regenerated the single 1-line barrel export in `packages/audio/src/index.ts` via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio`, and added `'maneuver-audio'` to `NON_ENGINE_DIRS` in `packages/audio/src/workbench.test.ts` (matching `#2474`, `#2516`, `#2571`, `#2645`).
5. **`packages/audio/src/maneuver-audio/maneuver-audio.test.ts`**
   - Added 6 comprehensive unit tests covering Mach hysteresis/cooldown/transonic rumble/vacuum silence, boost overdrive & barrel-roll/slingshot stereo Doppler whoosh, flycycle proximity/Doppler & strict zero-gain gating, hostile `NaN`/`±Infinity`/nullish finite-clamping, zero per-frame node allocations + N-wave double-impulse ramp verification + idempotent `dispose()` + minimal context fallback, and Rule-9 `@arcward/perfkit` `measureBudget` CPU budget (zero raw `performance.now()`).

## Verification & Measurements

- `pnpm exec biome check packages/audio/src/maneuver-audio packages/audio/src/index.ts packages/audio/src/workbench.test.ts` — PASS (`0` issues)
- `pnpm --filter @arcward/audio exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/audio exec vitest run --project node` — PASS (`57/57` files, `345/345` tests)
- `node tools/check/src/cli.ts` — PASS (`16/16` repo checks)
- `pnpm --filter @arcward/web build` — PASS (`1,823` modules in `1.34s`)

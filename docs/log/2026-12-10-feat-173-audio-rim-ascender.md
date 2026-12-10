# 2026-12-10 — Procedural Rim-Wall Vacuum Sky-Track & Spill-Mountain Ascender Audio (`@arcward/audio`, Refs #173 Mechanic #3)

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-terrain`)
- **Branch:** `antigravity/feat-173-audio-rim-ascender`
- **Issue:** `Refs #173` (Mechanic #3: Rim-wall vacuum sky-tracks & spill-mountain ascenders + Paul's WAT/WASM directive)
- **Scope (disjoint — `@arcward/audio` & `docs/log/` only):**
  - `packages/audio/src/rim-ascender/types.ts`
  - `packages/audio/src/rim-ascender/synth.ts`
  - `packages/audio/src/rim-ascender/public.ts`
  - `packages/audio/src/rim-ascender/rim-ascender.test.ts`
  - `packages/audio/src/rim-ascender/wasm.test.ts`
  - `packages/audio/src/rim-ascender/wasm/rim-ascender-kernel.wat`
  - `packages/audio/src/rim-ascender/wasm/rim-ascender-kernel.wasm`
  - `packages/audio/src/rim-ascender/wasm/build.ts`
  - `packages/audio/src/rim-ascender/wasm/bytes.ts`
  - `packages/audio/src/rim-ascender/wasm/index.ts`
  - `packages/audio/src/index.ts` (regenerated via `exports-cli.ts`)
  - `packages/audio/src/workbench.test.ts` (`NON_ENGINE_DIRS` += `'rim-ascender'`)
  - `docs/log/2026-12-10-feat-173-audio-rim-ascender.md`

## What was built

1. **Three-layer procedural rim-wall ascender & sky-track synthesizer (`RimAscenderSynth`):**
   - **Layer 1 — Maglev rail harmonic hum, stator sleeper pulse cadence & pressurized cabin bed:** Speed-scaled electromagnetic drive resonance (`68–380 Hz` fundamental + 2nd/3rd harmonics + `0.5x` warm sub-body), periodic track stator/sleeper pulse cadence (`speedMps / 18 m`, clamped and halved under `reducedMotion`), and sealed pressurized-cabin hull resonance (`112 Hz + 168 Hz`) that smoothly fades in below `RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY = 0.65` and remains structurally audible when riding the vacuum sky-track (`airDensity <= 0.01`).
   - **Layer 2 — Barometric thinning-air & vacuum transition whisper:** Stereo uncorrelated xorshift32 noise through a State-Variable Filter (SVF) bandpass whose gain and center frequency (`1,650 Hz -> 240 Hz`) smoothly attenuate as atmospheric density drops, reaching exact `0.0` in vacuum (`airDensity <= 0.01`).
   - **Layer 3 — Spill-mountain reentry aero-brake rush:** Dynamic-pressure 2-stage lowpass deceleration roar + high-Mach thermal shock SVF bandpass + stereo buffeting LFO (calmed to static modulation under `reducedMotion`), scaling smoothly with `reentryDecelG`, `machNumber`, and `airDensity`, and strictly `0.0` in vacuum.
2. **Hand-written zero-import WAT/WASM DSP kernel (`rim-ascender-kernel.wat`):**
   - Compiled binary: **`2,724 B <= 4,096 B`** synchronous `AudioWorkletGlobalScope` / main-thread / Worker / Node budget.
   - **`0` WASM imports**, static 1-page linear memory (`(memory (export "mem") 1 1)`, `65,536 B`, `0` `memory.grow`).
   - Pure-JS `atob`/`Buffer`-free base64 decoder in `wasm/index.ts` with automatic clean pure-TS fallback whenever `WebAssembly` is unavailable, disabled, or throws.
   - Zero heap allocations in `processBlock(outL, outR)`, exact `0.0000` silent fast-path when idle/uncoupled in vacuum or muted & settled, C1 soft-knee `[-1, 1]` limiting (`knee = 0.68`, `ceil = 0.92`), denormal flushing (`1e-24`), and bit-identical `monoAudio` fold-down.
3. **Accessibility & hardening (`docs/design/30-accessibility.md`):**
   - Prototype-safe (`Object.hasOwn`), `-0`-free, `NaN`/`±Infinity`-safe telemetry sanitization (`sanitizeRimAscenderSample`, `mergeRimAscenderSample`).
   - Gain-independent WCAG accessible caption cues (`describeRimAscenderCue`) across `maglev-rail-climb`, `thinning-air-ascent`, `vacuum-skytrack-hum`, and `reentry-aerobrake-rush` with stereo direction (`left` / `center` / `right`) centered cleanly in `monoAudio` mode.

## Measurements & Off-GPU Verification

- **WAT/WASM binary check (`build.ts --check`):** `OK: rim-ascender-kernel.wasm (2724 B <= 4096 B) and bytes.ts match rim-ascender-kernel.wat` (`0` imports, `1` static page, `0` `memory.grow`).
- **Differential parity (`wasm.test.ts`, 6 regimes + multi-chunk `5,000` frames + interleaved dual engines + mid-stream TS<->WASM toggle):** **`maxAbsDiff = 1.490e-8`** (`< 1.000e-6` limit).
- **Rule-9 AudioWorklet CPU budget (`128`-frame stereo block @ `48 kHz`, `@arcward/perfkit` `measureBudget`, `10` repeats):**
  - **WASM kernel:** **`0.0061–0.0064 ms`** raw (`norm = 0.0055–0.0063 ms`, `runnerFactor = 1.00–1.22`, real budget `<= 0.05 ms`, `10x` CI cap `0.50 ms`).
  - **Pure TS fallback:** **`0.0134–0.0144 ms`** raw (`norm = 0.0134–0.0144 ms`).
  - **Measured WASM vs TS speedup:** **`2.15×–2.33×`** steady-state (`3.34×` peak).
- **Node test suite (`--project node --repeats 10`):** `3/3` files (`rim-ascender.test.ts`, `wasm.test.ts`, `workbench.test.ts`), `16/16` tests × `10` repeats PASS in `1.53 s`.
- **Full GPU / browser `pnpm check` (`pnpm install --frozen-lockfile --prefer-offline`):**
  - Uncached on merge commit **`6b8919bda`** (merged latest `origin/main` `61f5bf8e1`, `0` edits in `packages/audio/` beyond Part-1 PASS `c133a7ef5`): **`pnpm check passed on 6b8919bda in 22 s`** (`17/17` repo checks `2.8 s`, affected `@arcward/audio` + `@arcward/web` tasks PASS, uncached `@arcward/audio:test:browser` **`14 passed (14)` files / `32 passed (32)` tests in `6.51 s`**).

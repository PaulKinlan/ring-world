# 2026-12-10: Procedural Hydrofoil Water-Skim, Foil Hum & Rim-Cascade Spray Audio (`Refs #173` Mechanic #5)

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity gemini-4-neon-high]`)
- **Branch:** `antigravity/feat-173-audio-hydro-skimmer`
- **Issue:** Refs `#173` Mechanic #5 (River Hydro-Skimmer & Continental Water-Skim Audio with pure hand-written WAT/WASM DSP kernel)

## Summary of Changes

1. **Types, Target Resolver & WCAG Accessible Captions (`packages/audio/src/hydro-skimmer/types.ts`):**
   - Prototype-safe (`Object.hasOwn`), `-0`-free, `NaN`/`Infinity`-safe sanitizer (`sanitizeHydroSkimmerSample`, `mergeHydroSkimmerSample`).
   - Rotating-frame hydrofoil target resolver (`computeHydroSkimmerTargets`, `computeEffectiveTakeoffSpeedMps`, `classifyHydroSkimmerRegime`) driving 3 speed/regime-modulated layers:
     1. **Hull displacement wash:** low-speed bow/hull water wash that recedes cleanly as the craft lifts onto foils above `effectiveTakeoffMps = 8.5 * sqrt(max(gRatio, 0.25))`.
     2. **Laminar hydrofoil singing hum:** rising fundamental + harmonic overtones (2nd/3rd harmonics + subtle sub-body) modulated by `gRatio` and `cavitationMargin`, transitioning into aerated cavitation flutter below `cavitationMargin < 0.25`.
     3. **Rim-cascade mist spray & slipstream wind rush:** stereo Chamberlin SVF bandpass mist + low-mid cascade body + air-density-scaled wind rush.
   - Strict vacuum honesty (`airDensity <= 0.015` -> exact `0.0000` silence) and WCAG `30-accessibility.md` support (`monoAudio` bit-identical fold-down, `reducedMotion` calm modulation, and `describeHydroSkimmerCue` operating independently of `gain` so muted/deaf players still receive directional captions).
2. **Pure Hand-Written WAT/WASM DSP Kernel (`packages/audio/src/hydro-skimmer/wasm/`):**
   - `hydro-skimmer-kernel.wat` -> `hydro-skimmer-kernel.wasm` (**`2,621 B <= 4,096 B`**, `0` imports, static 1-page `(memory (export "mem") 1 1)`, `0` `memory.grow`, exports `mem` and `renderBlock`).
   - `build.ts` (`wat2wasm` build + `--check` verifier), `bytes.ts` (base64 payload), and `index.ts` (`atob`-free / `Buffer`-free `AudioWorkletGlobalScope`-safe synchronous decoder & lazy singleton kernel).
3. **Zero-Allocation Stereo Synthesizer (`packages/audio/src/hydro-skimmer/synth.ts`, `public.ts`):**
   - `HydroSkimmerSynth` with automatic WASM acceleration and exact pure-TS fallback, exact `0.0000` silent fast-path, C1 soft-knee limiting in `[-1, 1]`, denormal flushing, and nullish/non-`Float32Array` runtime guards.
   - Regenerated `packages/audio/src/index.ts` via `exports-cli.ts` and registered `'hydro-skimmer'` in `NON_ENGINE_DIRS` (`packages/audio/src/workbench.test.ts`).
4. **Tests (`hydro-skimmer.test.ts`, `wasm.test.ts`):**
   - `5` unit/regime/a11y/guard/budget tests + `6` WASM budget/clamp/fallback/differential-parity/interleaving/budget tests.

## Off-GPU Verification

- `node --experimental-strip-types packages/audio/src/hydro-skimmer/wasm/build.ts --check`: PASS (`2,621 B <= 4,096 B`, `0` imports, static 1-page memory)
- `pnpm --filter @arcward/audio exec vitest run --project node --repeats 10 src/hydro-skimmer/hydro-skimmer.test.ts src/hydro-skimmer/wasm.test.ts`: PASS (`2/2` files, `11/11` tests x10)
  - Differential parity across 6 regimes/block sizes: **`maxAbsDiff = 1.490e-8`** (limit `< 1.000e-5`)
  - Rule-9 128-sample block CPU budget (`<= 0.05 ms` real / `0.50 ms` 10x cap): **`wasm = 0.0040–0.0044 ms` (`norm = 0.0039–0.0044 ms`) vs `ts = 0.0097–0.0102 ms` (`2.30x–2.54x` WASM speedup)**
- `pnpm --filter @arcward/audio lint` (`biome check .`): PASS (`437` files, `0` warnings, `0` fixes)
- `pnpm check --browser=none`: PASS (`13 s`: `17/17` repo checks; `@arcward/audio:lint`, `@arcward/audio:typecheck`, `@arcward/audio:test:node` `91/91` files / `529/529` tests; `@arcward/web:typecheck`, `@arcward/web:build`, `@arcward/web:test:node` `262/262` files / `1498/1498` tests)
- `#8544` IP & absolute host path scan: `0` hits across all owned files

## GPU Verification (`[gpu-lock]`)

- Merged latest `origin/main` (`0c66456e4`) cleanly (`0` `.ts`/`.wat`/`.wasm` edits beyond Part-1 PASS `745fd6ac3`).
- Ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on `0afbee6a5` (identical code to final pushed commit):
  - **`pnpm check passed on 0afbee6a5 in 18 s`**
  - `repo checks`: `17/17` passed in `2.7 s` (incl. `wasm-budget`, `exports`, `test-hygiene`)
  - `typecheck, lint, Node tests, and build (affected)`: passed in `8.0 s` (`@arcward/audio:lint` `437` clean, `@arcward/audio:typecheck`, `@arcward/audio:test:node` `91/91` files / `529/529` tests, `@arcward/web:typecheck`, `@arcward/web:build`, `@arcward/web:test:node` `264/264` files / `1505/1505` tests)
  - `browser tests (@arcward/audio)`: **`14 passed (14)` files / `32 passed (32)` tests in `5.37 s`** (`6.3 s` incl. turbo)

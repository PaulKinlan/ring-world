# 2026-12-09 — `test(web/weather-terminator): harden & test boot bridge` (`#1873`)

- **Tool / Model:** `antigravity gemini-flash-next` (`ui-craft` worker, `0` Mac GPU held)
- **Branch:** `antigravity/feat-web-weather-terminator-tests` (from `origin/main@07dac03d`)
- **Task:** `#1873` (`Refs #1106` terminator microclimate)

## What changed

1. **Runtime boundary hardening (`apps/web/src/weather-terminator/boot.ts`)**:
   - Fixed `clamp(v, lo, hi)` so `+Infinity` clamps to `hi`, `-Infinity` clamps to `lo`, and `NaN` returns neutral `0` when `[lo, hi]` spans `0` (otherwise `lo`) instead of silently treating `+Infinity` as `lo`.
   - Guarded `computeTerminatorCaptionCue` against non-finite `yawRad`, `gustS`, `gustU`, `gustMps`, `mistDensity`, `dewGlint`, `audioGustLevel`, and `nowMs` (preventing `Infinity / Infinity = NaN` pan corruption).
   - Validated finite positive `spec.circumferenceM` and `spec.widthM`, wrapped climate cache movement distance cleanly across the `s = 0` ring seam (`min(rawDs, max(0, C - rawDs))`), and clamped `climate.wetness` (`[0, 1]`) and `climate.tempC` (`[-120, 90]`).
   - Ignored non-finite `artificialRepairs.repairedMask` payloads, reset `hasSample` and caption cooldown (`-CAPTION_COOLDOWN_MS`) inside `onRingChange`, guarded non-finite `nowMs()` clock readings, and added a safe `CustomEvent` fallback.
2. **Comprehensive off-GPU tests (`apps/web/src/weather-terminator/boot.test.ts`)**:
   - Asserts `terminator-weather` remains off bare `/` (`SKELETON_DEFAULT_FLAGS` and `resolveSkeletonDefaultFlags(parseFlags(''))`) for zero default overhead.
   - Verifies `computeTerminatorCaptionCue` (`none` phase returns `null`, `Infinity`/`NaN` gusts/yaw/clock sanitization, stereo panning left/right under yaw rotation).
   - Covers missing/degenerate `RingSpec`, null/non-finite view poses, non-finite climate outputs, and 12s caption cooldown suppression & re-emission.
   - Verifies `s = 0` seam distance wrapping avoids redundant climate cache rebuilds, `artificialRepairs` non-finite masking, `onRingChange` state reset, idempotent `stop()` listener/timer detachment, and Rule-9 CPU polling budget via `@arcward/perfkit` `measureBudget`.

## Measurements & Checks

- `pnpm biome check --write apps/web/src/weather-terminator`: `Checked 2 files in 52ms. No fixes applied.`
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `pnpm --filter @arcward/web exec vitest run --project node src/weather-terminator src/flags/terminator-weather.test.ts`: **2/2 files (7/7 tests) passed** in `1.12s`.
  - `[web-weather-terminator] evaluateNow=0.00257 ms/poll (budget 0.50 ms, factor=1.00)` (Rule-9 10x CI threshold: `< 5.0 ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web build`: PASS (`743 modules transformed`, `✓ built in 1.16s`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `99/100` files (`446/448` tests) passed; the only failing file was `src/flags/audio-stings.test.ts` failing with the pre-existing `origin/main` `#1851` timing flake (fixed in pending `PR #1866`).

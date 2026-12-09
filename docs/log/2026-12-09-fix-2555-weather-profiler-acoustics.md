# Fix #2555 & #2541 (Part 2): Weather-Coupled Opt-Out, Perf Profiler Hotkey/Escape Guards, & Habitat Acoustics Zero-Alloc `processBlock`/`worklet`

- **Branch:** `antigravity/fix-2555-weather-profiler-acoustics`
- **Issues:** `Closes #2555, Refs #2541`
- **Tool / Model:** `worldgen-terrain` (`[antigravity hydrogen-l-tf-high]`)
- **Scope:** `apps/web/src/flags/weather-coupled.ts`, `apps/web/src/weather-coupled/weather-coupled.test.ts`, `apps/web/src/perf-profiler/{boot.ts,perf-profiler.test.ts}`, `packages/audio/src/habitat-acoustics/{engine.ts,worklet.ts,habitat-acoustics.test.ts}`, `docs/log/2026-12-09-fix-2555-weather-profiler-acoustics.md`

## Changes

1. **`apps/web/src/flags/weather-coupled.ts` (`#2541` part 2):**
   - `hasOptOut` now checks both `boot.workerFlags` and `parseFlags(capturedInitialSearch)` for `no-weather-precip` and `-weather-precip` (since `resolveSkeletonDefaultFlags` strips opt-out tokens before `boot.workerFlags`), preventing `?flags=weather-coupled,no-weather-precip` from injecting `'weather-precip'`.

2. **`apps/web/src/perf-profiler/boot.ts` (`#2555` part 1):**
   - Hardened `shouldIgnorePerfProfilerHotkey`: added `ev.keyCode === 229` IME guard, Shadow DOM `ev.composedPath()[0]` + `doc.activeElement` + `role="textbox"|"searchbox"|"combobox"` editable checks wrapped in `try/catch`, `[aria-modal="true"]:not([hidden])` + `dialog[open]` modal check in `try/catch`, and `doc.documentElement?.classList?.contains('aw-clean')` Clean View check.
   - Fixed capture-phase `Escape` handler in `onWinKeyDown` so it respects `ke.defaultPrevented`, IME (`ke.isComposing || ke.keyCode === 229`), and open modals (`dialog[open]`, `[aria-modal="true"]:not([hidden])`) rather than stealing `Escape` from modal dialogs.

3. **`packages/audio/src/habitat-acoustics/{engine.ts,worklet.ts}` (`#2555` part 2):**
   - Hoisted `biomeWeights` tuples into static module-level `BIOME_WEIGHTS` table indexed directly without per-call array literal or destructuring allocations during `processBlock()`.
   - Updated `HabitatAcousticsProcessor.process()` in `worklet.ts` to resize `#monoScratch` at most once when a 1-channel host delivers `n > 128` frames, guaranteeing zero steady-state allocations on both 128-frame and oversized quanta.

## Checks Run

- `pnpm --filter @arcward/web exec biome check src/flags/weather-coupled.ts src/weather-coupled/weather-coupled.test.ts src/perf-profiler/`
- `pnpm --filter @arcward/audio exec biome check src/habitat-acoustics/`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/audio exec tsc --noEmit`
- `pnpm --filter @arcward/web exec vitest run --project node src/weather-coupled/weather-coupled.test.ts src/perf-profiler/`
- `pnpm --filter @arcward/audio exec vitest run src/habitat-acoustics/`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`

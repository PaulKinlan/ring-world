# 2026-12-11 — Eliminate Production Gesture-Unlock & `configure.js` LoAF Spikes (`#5078`, `Refs #4797`)

- **Tool / Model:** Antigravity (`gemini-pro`)
- **Branch:** `antigravity/perf-4797-prod-loaf-gesture-unlock`
- **Issue:** Closes `#5078`, Refs `#4797`

## Production Telemetry Diagnosis (`arcward.app/admin/api/summary?since=24h`)

1. **`input.latency p95 = 328 ms` (`DOMWindow.onpointerdown` 13 hits up to `109 ms`, `DOMWindow.onclick` up to `268 ms`):**
   - `apps/web/src/audio-director/boot.ts` synchronously invoked `music.unlock()` and all 21 `ensure*Started()` engine startups inside the first user gesture handler (`pointerdown` / `click`).
   - `apps/web/src/weather/boot.ts` and `apps/web/src/building/audio.ts` registered `isSettled: () => false` / missing settlement checks on `unlockAudioContextOnGesture`, keeping all 4 window gesture listeners (`pointerdown`, `keydown`, `touchend`, `click`) attached across every subsequent click and running synchronous `AudioWorklet` startup inside the input callback.
   - `apps/web/src/transit/audio.ts`, `apps/web/src/survival/audio.ts`, `apps/web/src/artifacts/boot.ts`, `apps/web/src/audio/ambience-boot.ts`, and `apps/web/src/underground-caves/boot.ts` executed synchronous worklet compilation/graph startup on gesture ticks.
2. **`configure-*.js` (`invoker: import.then`, max `431 ms` / `319 ms`):**
   - `apps/web/src/flags/*.ts` bundle into `apps/web/dist/assets/configure-*.js`, where ~40 active/default flags ran synchronously when `wire.ts` passed `immediateNames: new Set(defaults)` to `applyFlagsStaggered`, and concurrent `import().then(...)` attach callbacks stacked onto the same animation frame.

## Changes Implemented

- **Shared `8 ms` Frame-Budget & Post-Unlock Queues:**
  - `apps/web/src/skeleton/frame-yield.ts`: Added `createBudgetedYieldQueue`, `enqueueFlagMount`, and `mountLazyFlag<TMod>`. Work inside `<= 8 ms` runs synchronously with zero added delay; once the slice budget reaches `8 ms`, subsequent `import().then(...)` mounts serialize FIFO across `yieldToMain()` (`scheduler.yield()`). Kept `mountLazyFlag` in `frame-yield.ts` so `src/flags/*.ts` remain strictly acyclic with `import.meta.glob('../flags/*.ts')`.
  - `apps/web/src/skeleton/flags.ts`: Added `CORE_IMMEDIATE_FLAGS` + `LARGE_IMMEDIATE_BATCH_THRESHOLD = 6` (`MAX_NON_CORE_IMMEDIATE = 4`) overflow staggering in `applyFlagsStaggered`, plus re-exported `mountLazyFlag`.
  - `apps/web/src/audio/gesture-unlock.ts`: Added `enqueueAudioPostUnlock` (`alwaysYieldBeforeJob: true` FIFO queue over `yieldToMain()`) and `runAudioPostUnlock(ev, task, { isDisposed, forceSync })` so `new AudioContext()` + `ctx.resume()` stay **100% synchronous** inside user-gesture ticks (`#4781` iOS/WebKit contract preserved) while heavy `AudioWorklet` / AudioGraph setup yields off the input handler in real browsers (`typeof AudioWorkletNode === 'function'` and no injected test mock).
- **Audio Callers Updated (staying disjoint from open PRs `#5042`, `#5059`, `#5068`, `#5071`):**
  - `apps/web/src/audio-director/boot.ts`: `director.resume()` runs synchronously; `music.unlock()` and the 21 engine startups stagger across 6 `enqueueAudioPostUnlock` waves on real user gestures.
  - `apps/web/src/weather/boot.ts` & `apps/web/src/building/audio.ts`: Fixed `isSettled` predicates (`isAudioContextSettled`) so gesture listeners detach once the owned `AudioContext` reaches `'running'`; synchronous `new AudioContext()` + `resume()`, yielded `startWeatherAudio` / `startBuildingAudio`.
  - `apps/web/src/transit/audio.ts`, `apps/web/src/survival/audio.ts`, `apps/web/src/artifacts/boot.ts`: Synchronous `AudioContext` allocation/resume with `runAudioPostUnlock` deferral for worklet graph initialization.
  - `apps/web/src/audio/ambience-boot.ts`, `apps/web/src/underground-caves/boot.ts`: Routed `startAmbienceAudio` / `startSoundscapeAudio` startup through `enqueueAudioPostUnlock` when `typeof AudioWorkletNode === 'function'`.
- **Lazy Flag Mount Queuing:**
  - Updated 22 default/active flag modules (`apps/web/src/flags/{audio-ambience,audio-director,audio-soundscape,audio-stings,caves-lighting,echo-stones,ecology,expedition-journal,fauna,flag-hub,lighter-graphics-offer,living-explore,mobile-quality-tier,physical-artifacts,ring-atlas,signal-cairns,terminator-weather,ui-onboarding-and-privacy,underground-caves,weather-coupled,weather-precip,weather}.ts`) to route dynamic-import attachment callbacks through `mountLazyFlag`.

## Verification

- **Targeted Unit Suites (`5x` repeat run, `0` flakes):**
  - `pnpm --filter @arcward/web exec vitest run --project node` across 14 files (`106/106` tests) + 5 repeats across `src/skeleton/chrome-perf.test.ts`, `src/skeleton/flags.test.ts`, `src/audio/runtime-boot.test.ts`, `src/building/boot.test.ts`, `src/audio-director/audio-director.test.ts` (`5/5` runs × `61/61` tests passed).
- **Off-GPU Workspace Check (`pnpm check --browser=none`, `0` cached):**
  - `repo checks`: `19/19` passed (`60.4 s`)
  - `@arcward/web:lint` (`biome check .`): `1199` files checked, `0` fixes/errors
  - `@arcward/web:typecheck`: passed
  - `@arcward/web:build` (`vite build`): `2568` modules transformed, passed
  - `@arcward/web:test:node`: `323 passed (323)` test files / `1909 passed (1909)` tests (`32.10 s`)
  - `Tasks: 4 successful, 4 total` (`34.862 s`), `pnpm check --browser=none` overall passed (`147 s`).
- **Full Uncached Chromium `pnpm check` (`7f773b4ba`, merged onto green `origin/main` `b1e746ab3`, `0` cached across browser tasks, `82 s`):**
  - `repo checks`: `19/19` passed (`4.4 s`)
  - `@arcward/web:build`: `2633` modules transformed, passed
  - `@arcward/web:test:node`: **`330 passed (330)` / `1960 passed (1960)`** (`28.26 s`)
  - `@arcward/web:test:browser` (`0` cached, `45.935 s`):
    - `chromium-isolated`: **`113 passed (113)` / `364 passed (364)`** (`31.89 s`)
    - `vitest.copy.config.ts`: **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** (`12.37 s`)

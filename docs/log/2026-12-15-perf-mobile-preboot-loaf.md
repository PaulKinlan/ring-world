# 2026-12-15 — perf(web): eliminate mobile 864 KB pre-boot flag gate, warm render worker on eval & slice boot/gesture LoAFs (#6605)

Refs #5374 · Closes #6605

## Why

The cold-boot critical-path audit on `origin/main` identified four main-thread / worker-boot bottlenecks:

1. **Mobile 2.45 MB / 863.9 KB gz pre-boot flag gate:** On coarse-pointer / touch cold boots, `preloadOptInConfigureFlags()` in `apps/web/src/skeleton/flag-manifest.ts` called `ensureDefaultApplyFlags()` (`virtual:arcward-default-flags-lazy`, 34 chunks, 2,452.3 KB raw / 863.9 KB gz) synchronously *before* `bootPage()` could spawn workers or call `requestAdapter()` (observed as a +705 ms post-DCL stall in mobile session telemetry).
2. **Render worker waiting for `init` before loading `render-boot.ts`:** `apps/web/src/workers/render.ts` delayed `import('./render-boot.ts')` (824.6 KB raw / 268.8 KB gz) and `navigator.gpu.requestAdapter()` until `bootstrapSeededWorker` received main-thread `init`.
3. **Immediate-flag `Scheduler.yield.then` LoAF (62–360 ms):** `applyFlagsStaggered()` in `apps/web/src/skeleton/flag-helpers.ts` ran up to 11 immediate `flag.apply(app)` hooks synchronously in one turn after `yieldToMain()`.
4. **Gesture unlock `DOMWindow.onpointerdown` LoAF (91 ms):** `notifyHubListeners()` in `apps/web/src/audio/gesture-unlock.ts` invoked all audio subsystem subscribers synchronously inside the `pointerdown` user-activation turn.

## What Changed

- **`apps/web/src/skeleton/flag-manifest.ts` & `apps/web/src/flags/mobile-shell.ts` & `apps/web/dev/rolldown-chunks.ts` & `apps/web/src/audio/gesture-unlock.ts`:**
  - Replaced `ensureDefaultApplyFlags()` in `needsMobileShellPreload()` with a direct lazy `import('../flags/mobile-shell.ts')` (`ensureMobileShellConfigureFlag()`).
  - Replaced `flags/mobile-shell.ts`'s static `boot-shared` import (`peekSharedAudioGestureContext`) with a synchronous `Symbol.for('arcward.audio.peekSharedAudioGestureContext')` lookup registered by `audio/gesture-unlock.ts`, and excluded `mobile/shell.ts` from `MAIN_LAZY_SHARED_GROUP` so `mobile-shell` emits as its own tiny chunk.
  - Measured `apps/web/dist/assets/mobile-shell-*.js` closure beyond `boot-shell`: **11.7 KB raw / 4.5 KB gz** (down from 2,452.3 KB raw / 863.9 KB gz, **-99.5% / -859.4 KB gz**).
- **`apps/web/src/workers/render.ts` & `apps/web/src/workers/render-prewarm.ts`:**
  - Added `prewarmRenderWorker` and `prewarmGpuAdapter` to start fetching `render-boot.ts` and issue a single speculative `requestAdapter({ powerPreference: 'high-performance' })` immediately on worker evaluation (while keeping `bootstrapSeededWorker` WebKit dual-eval protection, clean `__arcwardRenderStop` cancellation, and zero duplicate adapter/device allocations via self-restoring one-shot handoff).
- **`apps/web/src/skeleton/flag-helpers.ts`:**
  - Added `DEFAULT_IMMEDIATE_SLICE_BUDGET_MS = 10` (`sliceBudgetMs` option) so `applyFlagsStaggered()` yields via `yieldAnimationFrame` whenever immediate or staggered `flag.apply(app)` execution crosses 10 ms in a slice.
- **`apps/web/src/audio/gesture-unlock.ts`:**
  - Kept `new AudioContext()` allocation and `resume()` 100% synchronous inside the user gesture (preserving iOS/Safari WebKit audio unlock), while fanning out `notifyHubListeners` asynchronously across `enqueueAudioPostUnlock` yielded turns.
- **Unit tests:** Added / updated coverage in `apps/web/src/skeleton/initial-preload.test.ts`, `apps/web/src/workers/render-prewarm.test.ts`, `apps/web/src/skeleton/flags.test.ts`, and `apps/web/src/audio/runtime-boot.test.ts`.

## Verification

- Targeted unit suites (`pnpm --filter @arcward/web exec vitest run src/skeleton/initial-preload.test.ts src/skeleton/flags.test.ts src/skeleton/wire-yield.test.ts src/skeleton/bundle-diet.test.ts src/integration/detmath-seed.test.ts src/audio/gesture-loaf.test.ts src/audio/runtime-boot.test.ts src/workers/render-prewarm.test.ts`): `8/8` files (`55/55` tests) passed.
- Production chunk closure & `worklet-dist.test.ts`:
  - `apps/web/dist/assets/mobile-shell-*.js` closure beyond `boot-shell`: **11.7 KB raw / 4.5 KB gz** (vs 2,452.3 KB raw / 863.9 KB gz on `origin/main`).
  - `pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts`: `1/1` passed (`build=1534ms`, `worklets=35`, `jsAssets=670`, `preloads=8`, `bootClosure=71`).
- Stage 1 (`--strict --browser=none`, 0 Chromium): recorded on exact PR head after clean commit.

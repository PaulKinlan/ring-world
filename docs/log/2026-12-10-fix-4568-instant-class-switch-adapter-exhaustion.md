# 2026-12-10 — Fix `#4568` (`instant-class-switch.browser.test.ts` WebGPU adapter exhaustion in full `@arcward/web` browser suite)

**Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
**Branch:** `antigravity/fix-4568-instant-class-switch-adapter-exhaustion`
**Issue:** `#4568` (`Closes #4568`)

## Root Cause Found

1. **Unclosed `GPUDevice` / `OffscreenCanvas` bindings on render-worker shutdown (`apps/web/src/app.ts`, `apps/web/src/workers/render.ts`):**
   - `startApp().stop()` previously terminated `renderWorker` synchronously (`w.terminate()`) without calling `worker.stop()` -> `renderer.destroy()` (`gpu.device.destroy()`, `CanvasOutput.destroy()` -> `context.unconfigure()`, `targets.destroy()`, `passes.destroy()`).
   - Every earlier real-WebGPU browser test (`app.browser.test.ts`, `skeleton/*.browser.test.ts`, `mobile/integration.browser.test.ts`) leaked `GPUDevice` and `OffscreenCanvas` state and terminated render workers mid-frame or mid-WebGPU-init inside the shared Chromium/SwiftShader GPU process before `flags/instant-class-switch.browser.test.ts` ran.
2. **Unnecessary real-WebGPU worker churn & mid-init contention in `apps/web/src/app.browser.test.ts`, `apps/web/src/skeleton/skeleton-test-helpers.ts`, and `apps/web/src/mobile/integration.browser.test.ts`:**
   - `app.browser.test.ts` URL-fallback tests (`shows an error for a bad address...`, `opens / on a random small ring...`) booted full `defaultWorkers` and stopped right after `started` without waiting for `firstFrame` or checking rendering.
   - `canPresent()` in `skeleton-test-helpers.ts` and `mobile/integration.browser.test.ts` configured `OffscreenCanvas(4, 4)` without calling `ctx.unconfigure()` before `device.destroy()`, and `skeleton-test-helpers.ts` started `canPresent()` concurrently with `boot()`.

## Changes

- Added `apps/web/src/workers/render-stop.ts` (`attachRenderWorkerStop`) + `apps/web/src/workers/render-stop.test.ts` and wired it in `apps/web/src/workers/render.ts` so `{ __arcwardRenderStop: true, port }` stops `RenderWorker`, destroys `Renderer` (`GPUDevice` + `CanvasOutput.unconfigure()`), acks `port`, and closes the worker scope (or aborts cleanly if stop arrives while dynamic imports are resolving).
- Added `stopAsync?(): Promise<void>` to `App` (`apps/web/src/app.ts`) and `Skeleton` (`apps/web/src/skeleton/wire.ts`) with a `500 ms` safety fallback `terminate()`, keeping mock/non-`Worker` teardown synchronous.
- Updated `apps/web/src/app.browser.test.ts`, `apps/web/src/skeleton/skeleton-test-helpers.ts`, `apps/web/src/mobile/integration.browser.test.ts`, and `apps/web/src/flags/instant-class-switch.browser.test.ts` to await `stopAsync()`, call `ctx?.unconfigure()` in `canPresent()`, serialize `canPresent()` before `boot()`, and use protocol workers for URL-fallback checks in `app.browser.test.ts`.
- Added Node unit test coverage in `apps/web/src/app.test.ts` and `apps/web/src/workers/render-stop.test.ts`.

## Verification

- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): **PASS** (`0` errors)
- `pnpm --filter @arcward/web lint` (`biome check .`, `876` files): **PASS** (`0` fixes)
- `pnpm check` on `d100e6006` (post-`#4616` skeleton split, `4`-tab browser mode):
  - `pnpm check passed on d100e6006 in 55 s` (`repo checks` `17/17` in `1.7 s`, `@arcward/web:test:node` `245/245` files / `1425/1425` tests, `@arcward/web:test:browser` `chromium-isolated` `90/90` files `236/236` tests + `vitest.copy.config.ts` `89 passed | 1 skipped (90)` files `234 passed | 2 skipped (236)` tests [`skeleton-shared.browser.test.ts` skipped when `!crossOriginIsolated`], `38.4 s`).
- `CI=true pnpm --filter @arcward/web test:browser` (`1`-tab sequential mode on `d100e6006`):
  - `chromium-isolated`: `Test Files 90 passed (90)`, `Tests 236 passed (236)` in `35.17 s` (`instant-class-switch.browser.test.ts` PASS).
  - `vitest.copy.config.ts`: `Test Files 89 passed | 1 skipped (90)`, `Tests 234 passed | 2 skipped (236)` in `49.05 s` (`instant-class-switch.browser.test.ts` PASS).
- Final `pnpm check` + `CI=true pnpm --filter @arcward/web test:browser` re-verified on the final pushed merge commit (`origin/main` `129f5a151` + this log update) and recorded on the board / PR comment.

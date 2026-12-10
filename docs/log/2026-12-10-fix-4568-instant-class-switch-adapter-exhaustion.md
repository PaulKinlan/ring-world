# 2026-12-10 — Fix `#4568` (`instant-class-switch.browser.test.ts` WebGPU adapter exhaustion in full `@arcward/web` browser suite)

**Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
**Branch:** `antigravity/fix-4568-instant-class-switch-adapter-exhaustion`
**Issue:** `#4568` (`Closes #4568`)

## Root Cause Found

1. **Unclosed `GPUDevice` / `OffscreenCanvas` bindings on render-worker shutdown (`apps/web/src/app.ts`, `apps/web/src/workers/render.ts`):**
   - `startApp().stop()` previously terminated `renderWorker` synchronously (`w.terminate()`) without calling `worker.stop()` -> `renderer.destroy()` (`gpu.device.destroy()`, `CanvasOutput.destroy()` -> `context.unconfigure()`, `targets.destroy()`, `passes.destroy()`).
   - Every earlier real-WebGPU browser test (`app.browser.test.ts`, `skeleton.browser.test.ts`, `mobile/integration.browser.test.ts`) leaked `GPUDevice` and `OffscreenCanvas` state and terminated render workers mid-frame or mid-WebGPU-init inside the shared Chromium/SwiftShader GPU process before `flags/instant-class-switch.browser.test.ts` ran.
2. **Unnecessary real-WebGPU worker churn & mid-init kills in `apps/web/src/app.browser.test.ts` and `apps/web/src/skeleton/skeleton.browser.test.ts`:**
   - `app.browser.test.ts` URL-fallback tests (`shows an error for a bad address...`, `opens / on a random small ring...`) booted full `defaultWorkers` and stopped right after `started` without waiting for `firstFrame` or checking rendering.
   - `skeleton.browser.test.ts` `hud: false` booted a full `render` worker only to kill it after `250ms` (`Promise.race([sk.app.firstFrame, sleep(250)])`).
   - `canPresent()` in `skeleton.browser.test.ts` and `mobile/integration.browser.test.ts` configured `OffscreenCanvas(4, 4)` without calling `ctx.unconfigure()` before `device.destroy()`, and `skeleton.browser.test.ts` started `canPresent()` concurrently with `boot()`.

## Changes

- Added `apps/web/src/workers/render-stop.ts` (`attachRenderWorkerStop`) + `apps/web/src/workers/render-stop.test.ts` and wired it in `apps/web/src/workers/render.ts` so `{ __arcwardRenderStop: true, port }` stops `RenderWorker`, destroys `Renderer` (`GPUDevice` + `CanvasOutput.unconfigure()`), acks `port`, and closes the worker scope (or aborts cleanly if stop arrives while dynamic imports are resolving).
- Added `stopAsync?(): Promise<void>` to `App` (`apps/web/src/app.ts`) and `Skeleton` (`apps/web/src/skeleton/wire.ts`) with a `500ms` safety fallback `terminate()`, keeping mock/non-`Worker` teardown synchronous.
- Updated `apps/web/src/app.browser.test.ts`, `apps/web/src/skeleton/skeleton.browser.test.ts`, `apps/web/src/mobile/integration.browser.test.ts`, and `apps/web/src/flags/instant-class-switch.browser.test.ts` to await `stopAsync()`, call `ctx?.unconfigure()` in `canPresent()`, serialize `canPresent()` before `boot()`, and use protocol/noop render workers where rendering is not under test.
- Added Node unit test coverage in `apps/web/src/app.test.ts` and `apps/web/src/workers/render-stop.test.ts`.

## Verification

- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/web lint` (`biome check .`, `849` files): **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/app.test.ts src/workers/render-stop.test.ts`: **PASS** (`2/2` files, `14/14` tests)
- Full `@arcward/web` browser suite (`4`-tab + `CI=true` sequential) and `pnpm check`: pending `[gpu-lock]` turn.

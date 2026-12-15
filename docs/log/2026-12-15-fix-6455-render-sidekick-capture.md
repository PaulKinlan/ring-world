# 2026-12-15 — fix(render/worker): wire `createSidekickCaptureHandler` (#6455)

- **Author:** `[antigravity wave40-builder]`
- **Issue:** `#6455` (Refs `#4871`, `#5374`)
- **Branch:** `antigravity/fix-6455-render-sidekick-capture`

## Root Cause

`apps/web/src/sidekick/boot.ts` sends `{ v: 1, type: 'captureForSidekick', id, maxDim, hideAuthoredBy }` to the render worker when planning Sidekick commands. While `packages/render/src/sidekick-capture/index.ts` implemented and unit-tested `createSidekickCaptureHandler`, `packages/render/src/worker.ts` had zero callers of `createSidekickCaptureHandler` and did not handle `'captureForSidekick'` in `apply()`, causing Sidekick plan captures to silently hit the `1,200 ms` `captureTimeoutMs` timeout.

## Changes

- **`packages/render/src/frame/pass-targets.ts`**:
  - Added `createWorkerSidekickCaptureDispatch(opts)` using a cached lazy dynamic `import('../sidekick-capture/index.ts')` so bare `/` render-worker cold boot stays free of eager `sidekick-capture` bundle weight.
  - Enforces single-flight capture (`busy` / `inFlight`), fast flag gating (`flags.has('sidekick')`), dynamic `flags` / `quality` / `preset` lookup, safe cancellation when `stop()` / `stopAsync()` fires mid-capture, and transferable `ArrayBuffer` `sidekickCapture` replies.
  - Moved `isCoalescableWorkerEarly` out of `packages/render/src/worker.ts` into `enqueueRenderWorkerEarly`'s default predicate.
- **`packages/render/src/worker.ts`**:
  - Tracked `activeFlags` alongside `activeQuality` / `activePreset`, wired `case 'captureForSidekick':` in `apply()` to `sidekickCapture.handle(m)`, reset capture state in `stopResources()`, and deduplicated `postCapturedFrameError` (`755 -> 742` LOC, under the `759` LOC freeze).
- **`packages/render/src/worker.test.ts`**:
  - Added Node unit tests under `startRenderWorker captureForSidekick wiring (#6455)` covering:
    1. `captureForSidekick` (`hideAuthoredBy: 'none'`) -> WebP `sidekickCapture` reply + transferable `[webp]` and dynamic `setQuality` tier clamping (`384 px` medium -> `256 px` low).
    2. Fail-closed rejection without crashing when `sidekick` flag is disabled or `hideAuthoredBy: 'others'` is requested (authored passes `building`, `world-markings`, `signal-cairns`, `avatars` do not yet expose per-owner `SidekickVisibilityGuard` hooks).
    3. Single-flight busy guard across concurrent `captureForSidekick` messages and reply suppression on `stop()` teardown.

## Checks

- Pending Stage-1 full workspace verification (`--browser=none`; zero Chromium launched here).
- Pending Stage-2 `[chromium-slot]` browser verification (`packages/render` + `17/17` `@arcward/tool-bench test:browser`).

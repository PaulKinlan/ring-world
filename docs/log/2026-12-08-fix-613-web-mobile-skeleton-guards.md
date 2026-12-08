# Fix #613: Mobile shell/quality-tier configure leaks, post-dispose async races, and non-finite guards

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `terrain-fix`)
- **Date:** 2026-12-08
- **Issue:** #613
- **Branch:** `antigravity/fix-613-web-mobile-skeleton-guards`

## What I did

Audited `apps/web/src/{mobile/**,skeleton/**,quality.ts,flags/mobile-*.ts}` (100% disjoint from active web PRs) and fixed four verified lifecycle and numeric-robustness bugs:

1. **Pre-boot `configure()` cleanup & no-WebGPU guard (`apps/web/src/skeleton/{flags,wire}.ts`, `apps/web/src/flags/{mobile-shell,mobile-quality-tier}.ts`, `apps/web/src/mobile/quality/tier.ts`):**
   - Extended `FeatureFlag.configure?(opts)` to optionally return a teardown callback `(() => void) | undefined`, which `startSkeleton` records immediately so `skeleton.stop()` always tears down pre-boot resources even if `app.started` resolves `false` or `stop()` is called mid-boot.
   - `flags/mobile-shell.ts` skips installing the full-screen `"Tap to start"` overlay and `overflow: hidden; user-select: none` styles when WebGPU is unavailable (`opts.hasWebGPU === false` or `!('gpu' in navigator)`), and returns an idempotent teardown callback from both `configure()` and `apply()`.
   - Added `TierState.dispose()` in `mobile/quality/tier.ts` (wired via `flags/mobile-quality-tier.ts`'s `configure()` return) to detach the render-worker `fatal` listener, cancel pending `no-webgpu` microtasks, and remove `#quality-unsupported` on `skeleton.stop()` (while keeping `#quality-unsupported` visible when `app.started` resolves `false`).
   - Cancelled `applyTier`'s in-flight `requestAnimationFrame` on teardown and stopped sending `resize` messages once `state.unsupported` becomes set mid-session (`device-lost`).
2. **Post-`dispose()` async races, async `startAudio` rejection, and viewport guards (`apps/web/src/mobile/shell.ts`):**
   - Guarded `start()` synchronously and across `await fsCall` against `disposed`, preventing post-dispose `requestFullscreen`, `startAudio`, `wakeLock.request`, `screen.orientation.lock('landscape')`, and `mobile.started` / `mobile.refused` emissions.
   - Suppressed spurious `mobile.refused` telemetry when `dispose()` interrupts an in-flight `visibilitychange` wake-lock re-acquire.
   - Awaited thenables returned by `opts.startAudio()` inside `start()` (preserving synchronous invocation in the user activation turn) so rejected async audio reports `audio: 'refused'` consistently across return value, `mobile.refused`, and `mobile.started`.
   - Rejected `NaN`/`Infinity` viewport dimensions and sanitised non-finite offsets in `fit()`; checked `doc.fullscreenElement != null` in `refreshFullButton()`.
3. **Resolution governor & canvas scaling guards (`apps/web/src/mobile/quality/governor.ts`, `apps/web/src/quality.ts`):**
   - Guarded `createResolutionGovernor`, `setMaxScale`, `setRefreshMs`, and `observe` against `NaN`, `Infinity`, non-positive scales/spans, and negative `p95Ms`.
   - Sanitised non-finite or negative `cssWidth`/`cssHeight` and `deviceBox` dimensions in `scaledCanvasSize`.
4. **Walking-skeleton post-stop `firstFrame` guard & wrapped seam speed (`apps/web/src/skeleton/wire.ts`):**
   - Guarded `statusMessages` against `app.firstFrame` resolving after `skeleton.stop()`.
   - Extracted `viewSpeedMps` using `deltaPosS` so `statusLine` does not spike speed across the `s = 0` ring seam.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run typecheck`: PASS
- `pnpm --filter @arcward/web run lint`: PASS (`110` files, `0` errors, `0` warnings)
- `pnpm --filter @arcward/web exec vitest run --project node src/quality.test.ts src/mobile/quality/governor.test.ts`: **2/2** files, **27/27** tests PASS (`134 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/mobile/shell.browser.test.ts src/mobile/quality/tier.browser.test.ts src/skeleton/skeleton.browser.test.ts src/mobile/integration.browser.test.ts`: **4/4** files, **45/45** tests PASS (`20.61 s`)
- `pnpm --filter @arcward/web run build`: verified clean production bundle

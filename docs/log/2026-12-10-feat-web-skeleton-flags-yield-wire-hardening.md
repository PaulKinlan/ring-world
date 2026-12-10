# 2026-12-10 — Core Web Skeleton `flags.ts`, `frame-yield.ts` & `wire.ts` Hardening (`apps/web/src/skeleton/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-web-skeleton-flags-yield-wire-hardening`

## What I did

Hardened core bare-`/` web skeleton boot utilities (`apps/web/src/skeleton/{flags.ts,frame-yield.ts,wire.ts}`):

1. **`apps/web/src/skeleton/flags.ts`**
   - Fixed `allFlags()` where `{ name: undefined }` coerced to `'undefined'` inside `NAME.test(flag.name)` and silently passed validation; now rejects arrays and requires an own `string` `name` matching `NAME`.
   - Isolated throwing `opts.onError` and `opts.isStopped` callbacks inside `applyFlagsStaggered()` so one broken reporter never aborts remaining feature flags.
2. **`apps/web/src/skeleton/frame-yield.ts`**
   - Wrapped `requestAnimationFrame(...)` in `try/catch` inside `yieldAnimationFrame()` so synchronous host throws (detached/headless frames) fall back to `setTimeout(finish, 0)` instead of rejecting the promise and leaking `fallbackTimer`, and called `.unref?.()` on internal timers.
3. **`apps/web/src/skeleton/wire.ts`**
   - Fixed `.then(onFulfilled, onRejected)` on the lazy `import('../tool-dock/boot.ts')` call to `.then(...).catch(...)` so synchronous errors inside `attachToolDock()` are routed to `obs.error(...)` instead of becoming unhandled Promise rejections.
   - Wrapped `deltaPosS()` in `try/catch` inside `safeWrappedDeltaS()` so `viewSpeedMps()` falls back to modular wrapping instead of throwing `RangeError` on non-quantised circumferences.
   - Guarded nullish `requested` sets across `isFlagDisabled()`, `resolveSkeletonDefaultFlags()`, and `resolveBareRootWorkerFlags()`, nullish `loc.search` and non-array `opts.workerFlags` in `startSkeleton()`, and `.unref?.()` on the `NO_FRAME_MS` watchdog timer.
4. **Regression tests (`flags.test.ts`, `wire.test.ts`)**
   - Added unit coverage for `allFlags({ name: undefined })`, throwing `onError`/`isStopped`, throwing `requestAnimationFrame` in `yieldAnimationFrame()`, non-quantised circumference `viewSpeedMps()`, and nullish `requested` sets.

## Verification

- `pnpm exec biome check apps/web/src/skeleton/flags.ts apps/web/src/skeleton/flags.test.ts apps/web/src/skeleton/frame-yield.ts apps/web/src/skeleton/wire.ts apps/web/src/skeleton/wire.test.ts`: **5 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/flags.test.ts src/skeleton/wire.test.ts src/skeleton/bare-launchers.test.ts src/skeleton/bundle-diet.test.ts`: **4/4 files, 20/20 PASS (`1.11 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,178` modules, `1.33 s`)**

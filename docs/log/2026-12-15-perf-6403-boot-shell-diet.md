# 2026-12-15 — perf(web/boot): lazy-split non-Frame-1 skeleton/diagnostics out of bare `/` `boot-shell` (#6403, Refs #5374)

## Goal

Shrink the synchronous cold-boot preload closure on bare `/` (`index.html` + `modulepreload` chunks) by moving non-Frame-1 diagnostics, housekeeping, crash/telemetry tagging, stale-chunk UI, fallback status bar, and digging hotkey guards behind a single deferred dynamic-import barrel (`boot-deferred.ts`) without adding net asset bloat (`jsAssets <= 810`), breaking tick-0 chunk-reload protection, or delaying Frame-1 boot.

## What changed

- **`apps/web/src/skeleton/boot-deferred.ts` (new single deferred barrel):** Consolidates `runBootHousekeeping()` (`build-info.ts`, `cpu-performance.ts`, `speculation-rules.ts`, `sw-register.ts`), `attachSkeletonCrashReportTags` (`crash-report.ts`), `scheduleSecondaryBootAttachments` (`secondary-boot.ts`), `installStaleChunkRecovery` / `reportLazyImportError` (`stale-chunk.ts`), `statusLine` (`status-line.ts`), and `perf-profiler/device.ts` behind one lazy `import()` target.
- **`apps/web/src/main.ts`:** Replaced static housekeeping imports with lazy `import('./skeleton/boot-deferred.ts')` inside `scheduleBootHousekeeping()` after `yieldToMain()`.
- **`apps/web/src/skeleton/chunk-reload.ts` & `apps/web/src/skeleton/stale-chunk.ts` & `apps/web/src/skeleton/frame-yield.ts` & `apps/web/src/flags/ui-onboarding-and-privacy/mount.ts`:**
  - Removed static `stale-chunk.ts` imports from `chunk-reload.ts`, `frame-yield.ts`, `wire.ts`, and `ui-onboarding-and-privacy/mount.ts`.
  - Added `registerActiveStaleChunkReporter` / `dispatchRegisteredStaleChunk` in `chunk-reload.ts` plus a lightweight tick-0 `vite:preloadError` / `unhandledrejection` / `error` chunk-reload handler that triggers `tryGuardedStaleChunkReload` immediately and lazily hydrates `stale-chunk.ts` UI via `boot-deferred.ts` only on cooldown/failure.
- **`apps/web/src/skeleton/wire.ts` & `apps/web/src/skeleton/status-line.ts`:** Moved fallback skeleton HUD helpers (`statusLine`, `statusText`, `viewSpeedMps`) out of `wire.ts` into `status-line.ts` (loaded via `boot-deferred.ts` only when `!hideSkeletonHud`), and moved `attachSkeletonCrashReportTags` + `scheduleSecondaryBootAttachments` onto `boot-deferred.ts` inside `app.started.then(...)`.
- **`apps/web/src/app.ts`:** Moved `perf-profiler/device.ts` calls (`recordAppRenderSize`, `recordAppRenderAdapterFlags`, `recordAppRenderReady`, `buildPerfDeviceInfo`, `formatPerfDeviceEventFields`) behind an ordered lazy `enqueuePerfDevice` promise against `./skeleton/boot-deferred.ts`.
- **`apps/web/src/skeleton/bare-launcher-flags.ts` & `apps/web/src/skeleton/digging-hotkey.ts`:** Separated `DIG_HOTKEY_CODE` and `shouldIgnoreDiggingHotkey` (which imports `keyboard-guards.ts`) into `digging-hotkey.ts`, updating `bare-launchers.ts` and `digging/boot.ts`, keeping `keyboard-guards.ts` off `boot-shell`.
- **`apps/web/vite.config.ts`:** Removed the deferred skeleton/housekeeping/device files (`cpu-performance`, `crash-report`, `secondary-boot`, `speculation-rules`, `stale-chunk`, `build-info`, `sw-register`, `perf-profiler/device`, `keyboard-guards`) from `MAIN_BOOT_SHELL_RE` and kept shared helpers (`build-info`, `keyboard-guards`, `digging-hotkey`, `stale-chunk`, `perf-profiler/device`) in `MAIN_BOOT_SHARED_GROUP` so `lazy-shared` stays isolated from bare `/`.
- **Tests (`apps/web/src/skeleton/initial-preload.test.ts`, `apps/web/src/skeleton/chunk-reload.test.ts`, `wire.test.ts`, `skeleton-defaults.browser.test.ts`):** Added static value-import guards preventing regressions in `main.ts`, `app.ts`, `wire.ts`, `chunk-reload.ts`, `frame-yield.ts`, `bare-launcher-flags.ts`, and `ui-onboarding-and-privacy/mount.ts`, plus tick-0 chunk-reload handler tests.

## Measurements (`origin/main@3b615ce4b` -> `antigravity/perf-6403-boot-shell-diet`)

Measured via `pnpm --filter @arcward/web build` (`zlib.gzipSync(..., { level: 9 })` on `apps/web/dist/index.html` and all `<link rel="modulepreload">` / `<script>` assets):

| Asset | Before (`origin/main@3b615ce4b`) | After (`perf-6403`) | Delta |
| --- | --- | --- | --- |
| `boot-shell-*.js` | `223,138 B` raw / `78,800 B` gz9 | `197,094 B` raw / `70,710 B` gz9 | `-26,044 B` raw / `-8,090 B` gz9 |
| `main-*.js` | `838 B` raw / `485 B` gz9 | `1,749 B` raw / `895 B` gz9 | `+911 B` raw / `+410 B` gz9 |
| Remaining static preloads (`index.html`, `yellow`, `_virtual_arcward-flag-manifest`, runtimes) | `23,595 B` raw / `7,924 B` gz9 | `23,591 B` raw / `7,926 B` gz9 | `-4 B` raw / `+2 B` gz9 |
| **Total bare `/` preload closure** | **`247,571 B` raw / `87,209 B` gz9** | **`222,434 B` raw / `79,531 B` gz9** | **`-25,137 B` raw / `-7,678 B` gz9 (`-8.8%`)** |

- `dev/worklet-dist.test.ts`: `jsAssets = 810` (`<= 810`), `preloads = 7`, `bootClosure = 72` (`<= 80`).
- `vite.config.test.ts`: `7/7` passed (`0` `lazy-shared` / `sim-shared` / `worldgen-shared` leaks).

## Stage-1 Checks

- `pnpm --filter @arcward/web exec biome check --write ...`
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` (`0` Chromium launched)

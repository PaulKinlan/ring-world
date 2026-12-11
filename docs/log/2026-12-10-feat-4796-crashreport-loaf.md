# 2026-12-10 — `window.crashReport` Diagnostic Tags & Extended LoAF Attribution (`#4796`)

- **Agent:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/feat-4796-crashreport-loaf`
- **Issue:** `Closes #4796`

## Summary

Implemented the two zero-regression Chrome observability capabilities approved in `#4796`:

1. **Crash Reporting Key-Value API (`window.crashReport`)** in `packages/obs/src/browser-sources.ts` (re-exported from `packages/obs/src/index.ts`):
   - Added `initCrashReport(initialTags?, opts?)`, `setCrashReportTag(key, value, opts?)`, `deleteCrashReportTag(key)`, and `resetCrashReport()`.
   - Strictly feature-detected (`globalThis.crashReport` with `.initialize` / `.set`), handling async `Promise` `initialize(bytes)`, synchronous `initialize`, and `.set`-only shapes while queuing tags written during initialization.
   - Respects `telemetryEnabled()` (`navigator.globalPrivacyControl === true` / `Sec-GPC: 1`, `?telemetry=off`, `arcward_telemetry=off` cookie) and explicit `{ telemetry: false }` opt-out without ever calling `initialize()` or `set()`.
   - Enforces low-cardinality bounds: key allow-regex (`^[A-Za-z][A-Za-z0-9._-]{0,31}$`), prototype key rejection, hard cap of `16` distinct keys, `64`-char `scrubText`-cleaned values, and deduplication of unchanged values.
2. **Extended LoAF (`long-animation-frame`) Attribution** in `packages/obs/src/browser-sources.ts`:
   - Captures `styleAndLayoutStart`, `styleDuration` (direct or derived from `(startTime + duration) - styleAndLayoutStart`), and `forcedStyleDuration` (direct or summed across `scripts[].forcedStyleDuration` / `scripts[].forcedStyleAndLayoutDuration`), omitting extended keys cleanly when not exposed by the browser.
   - Records `obs.hist('main.loaf.style')` and `obs.hist('main.loaf.forcedStyle')` histograms for every frame before the `20/min` event rate limit so `/admin` perf metrics distinguish HUD style/layout thrash from JS/worker stalls.
   - Sanitizes LoAF script `sourceURL` strictly to same-origin path only (`sanitizeLoafScriptSource`, stripping queries, fragments, emails, credentials, and cross-origin / extension / `data:` / `blob:` URLs) and sanitizes `invoker` (`sanitizeLoafInvoker`) plus optional per-script `forcedStyleDuration` and `invokerType`.
3. **Walking Skeleton World & GPU Tag Wiring** in `apps/web/src/skeleton/crash-report.ts` & `apps/web/src/skeleton/wire.ts`:
   - Publishes bounded diagnostic tags (`ringClass`, `habitat`, `qualityTier`, `mode`, `gpuVendor`, `gpuArch`, `activeFlagCount`) when `app.started` resolves (honoring `app.hub.telemetry`), reading any already-recorded `render.ready` adapter state via `getRecordedAppDeviceState(app)` and subscribing to `onQualityChange`, `onRingChange`, `sim.on('view')`, and `render.on('ready')` with clean teardown on `stop()`.

## Checks

- `pnpm exec biome check` (6 touched source/test files): PASS (`0` errors, `0` warnings)
- `pnpm --filter @arcward/obs exec vitest run --project node --repeats 5 src/browser-sources.test.ts`: PASS (`9/9` × 5 in `1.59 s`, `0` flakes)
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 5 src/skeleton/crash-report.test.ts`: PASS (`3/3` × 5 in `1.11 s`, `0` flakes)
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 3 src/skeleton/crash-report.test.ts src/skeleton/wire.test.ts src/skeleton/bundle-diet.test.ts`: PASS (`13/13` × 3)
- Off-GPU `pnpm check --browser=none --no-shared-browser` (merged with `origin/main` `e4c4b292c`): PASS (`pnpm check passed on d00e821bf in 54 s`; `19/19` repo checks + `23/23` Turbo tasks across `@arcward/{audio,collector,obs,render,sim,ui,web}`, incl. `@arcward/obs` `9/9` / `102/102`, `@arcward/web` `typecheck`, `lint`, `build`, `test:node` `279/279` / `1,570/1,570`, and `@arcward/collector:build`)
- Full Chromium `[chromium-slot]` `pnpm check` (`@arcward/obs:test:browser` + `@arcward/web:test:browser`): queued pending `[chromium-slot]` handoff

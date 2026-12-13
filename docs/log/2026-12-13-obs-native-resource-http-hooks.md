# 2026-12-13 — `obs-native-resource-http-hooks` (#5506)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-5506-obs-resource-http-hooks`
- **Issue:** `#5506` (`docs/tasks/obs-native-resource-http-hooks.md`)
- **PR:** `#5763` (`Closes #5506`)
- **Design:** `docs/design/08-performance-and-observability.md`, `docs/design/32-telemetry-privacy.md`, `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`

## Completed

1. **Tests first (`packages/obs/src/resource-errors.test.ts`, `packages/obs/src/browser-sources.test.ts`):**
   - Verified capture-phase DOM resource errors for `<script>`, `<link>`, `<img>` (`currentSrc` + `src`), `<audio>`, and `<video>` emit `obs.event('resource.load_error', { tag, url })` + `obs.count('resource.load_error', 1)` with scrubbed paths (`scrubUrl`), while skipping non-resource elements and `ErrorEvent` instances (both `instanceof ErrorEvent` and structural `{ target: globalThis, error | lineno | message }`).
   - Verified same-origin `PerformanceResourceTiming` `responseStatus >= 400` emits `obs.event('resource.http_error', { status, path, initiator, ms })` + `obs.count('resource.http_error', 1)` while strictly ignoring `< 400` / `NaN` / missing statuses, `OBS_ENDPOINT` (`/_/obs`), `REPORTS_ENDPOINT` (`/_/reports`), cross-origin URLs, `data:` / `blob:` / extension URLs, and null origins.
   - Verified URL query secret and email redaction prior to deduplication (by scrubbed URL for load errors and `${status}:${path}` for HTTP errors) and windowed `<= 20/min` (`RESOURCE_ERROR_EVENTS_PER_MIN`) burst capping.
   - Extended `browser-sources.test.ts` to verify single `'resource'` `PerformanceObserver` reuse, capture-phase `'error'` attachment, and `Stop()` `removeEventListener('error', onResourceError, true)` teardown isolation.
2. **Implementation (`packages/obs/src/resource-errors.ts` `199` LOC `<= 220`, `packages/obs/src/browser-sources.ts` `635` LOC `<= 639` cap):**
   - Implemented `RESOURCE_ERROR_EVENTS_PER_MIN`, `createResourceLoadErrorHandler()`, and `createResourceHttpErrorHandler()` with shared `createWindowedDeduper` helper, zero `console.*` / `fetch` / `XHR` patching, and zero `@arcward/core` or `hub.ts` changes.
   - Wired capture-phase DOM listener into `observePageErrors(target)` (detaching via `removeEventListener('error', fn, true)`) and HTTP error inspection into `observePerformance()`'s single `'resource'` `PerformanceObserver`.
3. **Checks:**
   - `pnpm --filter @arcward/obs test:node`: `10/10` files, `114/114` tests passed (`764ms`).
   - `pnpm --filter @arcward/obs lint` & `typecheck`: clean (`34` files).
   - Off-GPU strict check (`40c9eeab5`, after `#5773` `MAIN_BOOT_SHELL_RE` unblock): `pnpm check passed on 40c9eeab5 in 120 s` (`22/22` repo checks, `23/23` uncached Turbo tasks, `bundle-budget: passed`).
   - Final full strict Chromium check (`pnpm check --strict`) recorded on PR `#5763` head comment.

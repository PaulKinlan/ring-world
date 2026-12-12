---
id: obs-native-resource-http-hooks
title: "Capture DOM resource load errors and PerformanceResourceTiming HTTP >= 400 failures in @arcward/obs"
milestone: M4
wave: 36
package: packages/obs
owns:
  - packages/obs/src/resource-errors.ts
  - packages/obs/src/resource-errors.test.ts
  - packages/obs/src/browser-sources.ts
  - packages/obs/src/browser-sources.test.ts
depends_on: []
critical_path: false
size: S
design: [08-performance-and-observability.md, 32-telemetry-privacy.md]
---

## Goal

Close silent client-side asset-load and same-origin HTTP `>= 400` failure blind spots in `@arcward/obs` using browser-native DOM and Performance APIs rather than monkey-patching `console.*` or `fetch`, with strict privacy scrubbing, deduplication, rate limiting (`<= 20/min`), and telemetry loop exclusion (tracked in `#5506`, decision `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`).

> **Hold note:** Held per Paul's instruction (2026-12-12) pending go-ahead before claiming or dispatching. Disjoint from `packages/obs/src/sinks/network.ts` (`#5418`, landed in `8914cf1c7`) and Wave 36 Slice 3 (`obs-error-breadcrumbs-ring`, `#5508`).

## Consumes

- `packages/core/src/obs.ts` (`OBS_ENDPOINT = '/_/obs'`, `REPORTS_ENDPOINT = '/_/reports'`)
- `packages/obs/src/recorder.ts` (`obs.event`, `obs.count`)
- `packages/obs/src/scrub.ts` (`scrubUrl`, `scrubText`)
- `packages/obs/src/browser-sources.ts` (`observePageErrors`, `observePerformance` — **frozen `max-loc` cap `639` LOC** in `tools/check/src/ratchets/god-files-allowlist.json`)

## Produces

- `packages/obs/src/resource-errors.ts` (`<= 220` LOC):
  - `RESOURCE_ERROR_EVENTS_PER_MIN = 20`
  - `createResourceLoadErrorHandler(): (ev: Event) => void`:
    - Ignores `ErrorEvent` instances (both `ev instanceof ErrorEvent` where defined and structural checks `'error' in ev || 'lineno' in ev || 'message' in ev` when `ev.target === globalThis`) so script exceptions handled by the bubble-phase `error` listener are never double-counted.
    - Inspects failed DOM resource targets (`<script>`, `<link>`, `<img>`, `<audio>`, `<video>`), extracting lowercase `tag` and raw `src` / `href` (or `currentSrc`).
    - Scrubs URL via `scrubUrl(...)` (dropping query secrets, fragments, credentials, emails), deduplicates per scrubbed URL within the session/window, enforces the `<= 20/min` sliding/windowed rate limit, and emits `obs.event('resource.load_error', { tag, url })` + `obs.count('resource.load_error', 1)`.
  - `createResourceHttpErrorHandler(readOrigin?: () => string | null): (entry: PerformanceEntry) => void`:
    - Inspects `(entry as PerformanceResourceTiming & { responseStatus?: number }).responseStatus`; skips entries without a finite numeric `responseStatus >= 400`.
    - Restricts strictly to same-origin requests (comparing parsed `URL` origin against page origin; ignores cross-origin, `data:`, `blob:`, and extension URLs).
    - **Feedback-loop guard:** Explicitly skips any path matching `OBS_ENDPOINT` (`/_/obs`), `REPORTS_ENDPOINT` (`/_/reports`), or subpaths beneath them so collector failures can never trigger recursive telemetry sends.
    - Scrubs path via `scrubUrl(entry.name)`, deduplicates by `${status}:${path}`, caps at `<= 20/min`, sanitizes `initiatorType` via `scrubText(...)` (max 32 chars), rounds finite duration `ms`, and emits `obs.event('resource.http_error', { status, path, initiator, ms })` + `obs.count('resource.http_error', 1)`.
- `packages/obs/src/browser-sources.ts` (must remain `<= 639` LOC frozen cap):
  - `observePageErrors(target)` attaches `target.addEventListener('error', onResourceError, true)` alongside existing bubble-phase `error` and `unhandledrejection` listeners and detaches it cleanly inside the returned `Stop` callback.
  - `observePerformance()` invokes the HTTP error handler inside its existing `watch('resource', ...)` callback without spawning a duplicate `PerformanceObserver`.
- `packages/obs/src/resource-errors.test.ts` & `packages/obs/src/browser-sources.test.ts`:
  - Unit tests covering capture-phase resource load errors, `ErrorEvent` non-duplication, `PerformanceResourceTiming.responseStatus >= 400`, `/_/obs` & `/_/reports` exclusion, cross-origin exclusion, query/email PII scrubbing, deduplication, `20/min` rate-limit cap, and clean listener teardown.

## Steps

1. Inspect `packages/obs/src/browser-sources.ts` (currently exactly `639` LOC, equal to its `god-files-allowlist.json` cap) and plan the minimal wiring edit (e.g. placing all logic in `resource-errors.ts` and compacting 2–3 comment/blank lines in `browser-sources.ts` so `browser-sources.ts` stays strictly `<= 639` LOC).
2. Write unit tests first in `packages/obs/src/resource-errors.test.ts` and extend `packages/obs/src/browser-sources.test.ts` covering:
   - Failed `<script>`, `<link>`, `<img>`, `<audio>`, `<video>` capture-phase events emit `resource.load_error` event + count with scrubbed path and lowercase tag; non-resource elements and `ErrorEvent` instances are skipped.
   - `PerformanceResourceTiming` entries with `responseStatus: 404` / `500` on same-origin paths emit `resource.http_error` event + count with `{ status, path, initiator, ms }`; `responseStatus: 200` / `0` / `undefined` are ignored.
   - Requests to `/_/obs`, `/_/obs?...`, `/_/reports`, and cross-origin URLs are strictly ignored even when `responseStatus >= 400`.
   - Query tokens and emails in resource URLs are stripped before deduplication and emission.
   - Duplicate failures for the same URL or `status + path` are suppressed; bursts of distinct failing URLs are capped at `20/min`.
   - Calling the `Stop` function returned by `observePageErrors()` removes the capture-phase listener (`removeEventListener('error', fn, true)`).
3. Implement `packages/obs/src/resource-errors.ts` and wire it into `observePageErrors` and `observePerformance` in `packages/obs/src/browser-sources.ts`.
4. Run `pnpm --filter @arcward/obs test` and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- Failed DOM resource loads emit scrubbed, deduplicated, rate-limited `resource.load_error` events and counts without double-counting JS `ErrorEvent`s.
- Same-origin `PerformanceResourceTiming` `responseStatus >= 400` responses emit scrubbed, deduplicated, rate-limited `resource.http_error` events and counts while strictly excluding `/_/obs`, `/_/reports`, and cross-origin URLs.
- `packages/obs/src/browser-sources.ts` remains `<= 639` LOC (`max-loc` passes) and `packages/obs/src/resource-errors.ts` is `<= 220` LOC.
- `pnpm --filter @arcward/obs test` and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-obs-native-resource-http-hooks.md`.

## Out of scope

- Monkey-patching `window.fetch`, `XMLHttpRequest`, or `console.*`.
- WebSocket handshake/close failure telemetry (`obs-ws-failure-telemetry`, `#5507`).
- Editing `packages/obs/src/sinks/network.ts` (handled in `#5418`) or `packages/obs/src/hub.ts` (`obs-error-breadcrumbs-ring`, `#5508`).
- Pure library hook with no user-facing flag required (runs inside `startHub` whenever `observePage` is enabled and respects `telemetry` opt-out automatically).

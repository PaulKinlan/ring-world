# 2026-12-10 — Core `@arcward/obs` Hub, Consent & Browser Sources Hardening (`packages/obs/src/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-obs-hub-consent-sources-hardening`

## What I did

Hardened core bare-`/` `@arcward/obs` telemetry runtime modules (`packages/obs/src/{hub.ts,consent.ts,browser-sources.ts}`):

1. **`startHub` (`packages/obs/src/hub.ts`)**
   - Guarded `stripReplayField` and `prepareRecords` with `isPlainObject(r.d)` + `Object.hasOwn(r.d, 'replay')` so malformed worker records carrying primitive or array `d` cannot throw `TypeError` on `'replay' in r.d` and crash batch delivery.
   - Extended `isPreviewHostname()` to normalize case/trailing dots, recognize IPv6 loopback (`::1` / `[::1]`), and isolate `globalThis.location?.hostname` reads in `try/catch`.
   - Guarded nullish `opts`, non-array `opts.ports`, duplicate/neutered `addPort()`, non-function `addSink().write` and `setCrashReplayProvider()`, prototype keys & arrays in `setContext()`, missing `globalThis.addEventListener` / `document.addEventListener` when `observePage: true` runs in non-DOM environments, and `.unref?.()` on the flush interval timer.
2. **Consent & query helpers (`packages/obs/src/consent.ts`)**
   - Guarded nullish/non-string inputs in `cookieValue()`, `telemetryEnabled()`, `applyTelemetryQuery()`, and `seedAddress()` (finite `x`/`y` check, `bigint` `seed` check).
   - Normalized leading `//` pathnames in `applyTelemetryQuery()` before `history.replaceState` to prevent protocol-relative URL misparsing.
3. **Browser sources (`packages/obs/src/browser-sources.ts`)**
   - Guarded non-array/nullish/non-string report entries in `observeReports()`.
   - Filtered nullish entries and sanitized `NaN` durations before sorting `long-animation-frame` `scripts` in `observePerformance()`.
   - Guarded `observePageErrors(target)` against missing `addEventListener` and isolated `removeEventListener('error')` / `removeEventListener('unhandledrejection')` so one teardown throw never leaks the sibling listener.
   - Required `Number.isFinite(m.bytes)`, `typeof p.measureUserAgentSpecificMemory === 'function'`, `typeof pending?.then === 'function'`, and `.unref?.()` in `observeMemory()`.
4. **Regression tests (`packages/obs/src/{hub,browser-sources}.test.ts`)**
   - Added unit regression tests covering primitive/array `r.d` in `prepareRecords`/`stripReplayField`, duplicate ports, non-DOM `observePage`, invalid sinks/providers/context, nullish/`NaN` LoAF `scripts`, and throwing `observePageErrors` teardown isolation.

## Verification

- `pnpm exec biome check packages/obs/src/`: **28 files, 0 issues**
- `pnpm exec tsc -p packages/obs/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/obs exec vitest run --project node`: **9/9 files, 98/98 PASS (`596 ms`; `obs.span = 5.87 ns/call` vs `50 ns` budget)**
- `pnpm --filter @arcward/obs exec vitest run --project chromium-isolated`: **3/3 files, 9/9 PASS (`1.73 s`; `unclean-exit heartbeat = 0.0046 ms/s` vs `0.05 ms/s` budget)**

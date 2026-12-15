# Log: perf(obs) lazy-load browser observers, network sink, and breadcrumbs (#6406)

- **Branch:** `antigravity/perf-6406-obs-lazy-browser-split` (branched from `origin/main@3b615ce4b`)
- **Issue:** `#6406` (Refs `#5374`)
- **PR:** `#6407` (`Closes #6406`)
- **Role:** `[antigravity m4-bundle]`

## What changed

Kept implementation edits inside `packages/obs/src/**` (plus this log and the coordinator-authorized `jsAssets.length` guard bump `810 -> 825` in `apps/web/dev/worklet-dist.test.ts` for Wave 62 lazy splits), preserving the public API (`packages/obs/src/index.ts`) and 100% of synchronous/async unit test behavior:

1. **Separated `packages/obs/src/runtime/` lazy modules out of `apps/web`'s `boot-shell` matchers (`#5374`):**
   - Moved heavy browser observers (`observeReports`, `reportData`, `observePerformance`, `observePageErrors`, `observeMemory`) into `packages/obs/src/runtime/browser-observers.ts`, decoupled from `initCrashReport`/`setCrashReportTag` in `packages/obs/src/browser-sources.ts` (so importing crash-report tag helpers no longer pulls PerformanceObserver/ReportingObserver/LoAF/resource-error hooks into `boot-shell`).
   - Moved resource error handlers into `packages/obs/src/runtime/resource-errors.ts`, batching into `packages/obs/src/runtime/batch.ts`, error breadcrumb formatting into `packages/obs/src/runtime/breadcrumbs.ts`, and sinks into `packages/obs/src/runtime/{network,console,user-timing}.ts`.
   - Kept the original entry paths (`browser-sources.ts`, `resource-errors.ts`, `batch.ts`, `breadcrumbs.ts`, `sinks/{network,console,user-timing}.ts`) as clean re-export facades so all existing imports and unit tests remain intact.
2. **Tick-0 buffering + dynamic hydration (`packages/obs/src/hub.ts` -> `packages/obs/src/hub-lazy.ts`):**
   - `startHub()` returns synchronously with minimal tick-0 state (`telemetry`, scrubbed `ctx`, custom `Sink` delivery, error-only console fallback, `attachLocal(receive)`, crash-replay stripping/capping, and shared `packages/obs/src/json.ts` helpers `utf8Length`/`safeJson`) and schedules async `import('./hub-lazy.ts')` (`18,478 B raw` / `6,908 B gz9`).
   - Buffers tick-0 events (last `25` breadcrumb candidates), tick-0 telemetry batches (up to `2,000` records, with synchronous `sendBeacon` fallback on early `flush(true)`/`stop()`), pre-hydration worker `MessagePort` payloads, and tick-0 DOM `error`/`unhandledrejection`/capture `error` events (`EARLY_ERROR_CAP = 64`), replaying everything in order once `hub-lazy.ts` hydrates and canceling cleanly on early `stop()`.
3. **Tests (`packages/obs/src/hub-lazy.test.ts`):**
   - Added 4 targeted unit tests verifying tick-0 breadcrumb seeding -> `networkSink` upload after hydration, synchronous `sendBeacon` fallback before hydration, tick-0 DOM `error` capture + `observePageErrors` replay, and clean early `stop()` cancellation.
   - Added a `globalThis.__vitest_browser_runner__` fallback shim in `packages/obs/src/unclean-exit/fixtures/child.html` (matching Vitest's worker plugin) so standalone HTML iframe fixtures execute dynamic `import()` cleanly under Vitest's browser dev server.

## Measurements (`@arcward/web build` before vs after, `origin/main@3b615ce4b`)

Measured across `apps/web/dist/index.html` and all preloaded `<link rel="modulepreload">` / `<script>` assets:

| Metric | Baseline (`3b615ce4b`) | After Split | Delta |
| --- | ---: | ---: | ---: |
| `boot-shell` raw | `223,138 B` | **`208,025 B`** | **`-15,113 B`** (`-6.77%`) |
| `boot-shell` `gz9` | `78,476 B` | **`73,540 B`** | **`-4,936 B`** (`-6.29%`) |
| Bare `/` preloaded total raw | `247,571 B` | **`232,458 B`** | **`-15,113 B`** (`-6.10%`) |
| Bare `/` preloaded total `gz9` | `86,952 B` | **`82,019 B`** | **`-4,933 B`** (`-5.67%`) |
| Lazy async `hub-lazy` chunk | `0 B` (inlined) | `18,478 B` raw / `6,908 B` `gz9` | Deferred off tick-0 |

Sourcemap audit confirms `browser-sources` observers, `resource-errors.ts`, `sinks/network.ts`, `sinks/user-timing.ts`, `sinks/console.ts`, `batch.ts`, and `breadcrumbs.ts` are completely absent from `boot-shell`.

## Checks

- `pnpm exec biome check packages/obs/src`: `43` files, `0` errors
- `pnpm --filter @arcward/obs typecheck`: passed (`0` errors)
- `pnpm --filter @arcward/obs test:node`: `12` passed (`12` files), `129` passed (`129` tests)
- Stage 1 off-GPU (`b09b28a46`, merged `origin/main@6550c9735`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on b09b28a46 in 105 s` (`23/23` tasks, `bundle-budget: passed`).
- Stage 2 full browser check (`pnpm check --strict`) executed on final merged `origin/main@3e7709065` head (see PR comment).

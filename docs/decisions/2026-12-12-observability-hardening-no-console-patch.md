# Observability hardening via structured `obs` instead of monkey-patching `console.*`

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul (2026-12-12)

## Context

In `docs/design/08-performance-and-observability.md`, all telemetry flows through `@arcward/obs`
and nothing else calls `console` directly. A full audit of `origin/main` established two facts:

1. Shipping runtime code already avoids raw `console.*`: `apps/web/src/` has `0` raw `console.*`
   calls, and 16 of 18 `packages/*/src/` packages have `0` runtime `console.*` calls. Only 7 lines
   across 4 files in `packages/transport/src/` (`channel.ts`, `job-pool.ts`, `snapshot.ts`,
   `ws-port.ts`) call `console.error` directly.
2. Three concrete observability blind spots exist today:
   - Silent DOM resource load failures (`<script>`, `<link>`, `<img>`, `<audio>`, `<video>`),
     same-origin HTTP `>= 400` responses, and live-presence WebSocket handshake/close failures are
     not captured by `@arcward/obs`.
   - Error records carry no preceding event breadcrumb trail to explain what happened right before
     a failure.
   - `packages/core/src/obs.ts` already allows `d?: Record<string, unknown>` on `k: 'error'`
     records (including `line`, `col`, `kind`, and `replay` from `packages/obs/src/hub.ts`), but
     `apps/collector/src/routes/obs.ts` currently drops `r.d` on ingest because D1 `errors` has no
     `data_json` column yet.

We considered globally monkey-patching `console.log`, `console.warn`, and/or `console.error` to
forward console output into `@arcward/obs`, versus enforcing structured `obs` usage statically and
closing the real capture/persistence gaps with browser-native hooks.

## Decision

We **adopt structured `obs` Observability Hardening (Wave 36, Slices 1–4)** and **reject
monkey-patching `console.log`, `console.warn`, or `console.error` globally**:

1. **Slice 1 (`obs-noconsole-and-transport-errors`, `#5505`):** Enforce Biome
   `suspicious.noConsole: "error"` via a scoped `overrides` block in `biome.json` covering
   `apps/web/src/**/*.ts{,x}` and `packages/*/src/**/*.ts` (exempting tests, specs, benches, soaks,
   workbenches, WASM build helpers, test fixtures/helpers, and `packages/obs/src/**`). Add optional
   `onError` hooks to `JobPool`, `serveJobs`, and `SnapshotReader`, remove the 7 raw
   `console.error` calls in `@arcward/transport` (keeping it Layer 3 independent of
   `@arcward/obs`), and forward transport errors to `obs.errorFrom(...)` in `apps/web` callers.
2. **Slice 2a (`obs-native-resource-http-hooks`, `#5506`):** Capture failed DOM resource loads via
   a capture-phase `error` listener (filtering out `ErrorEvent`) and same-origin HTTP `>= 400`
   responses via `PerformanceResourceTiming.responseStatus` (explicitly skipping `/_/obs` and
   `/_/reports` to prevent telemetry feedback loops), both scrubbed, deduplicated, and rate-limited
   to `<= 20/min`.
3. **Slice 2b (`obs-ws-failure-telemetry`, `#5507`, after `#5490`):** Emit scrubbed, rate-limited
   `net.ws_error` events and counts on live-presence WebSocket handshake errors and abnormal closes
   (`code !== 1000 && code !== 1001`) using route-template channel identifiers only (`'shard'` or
   `'presence'`).
4. **Slice 3 (`obs-error-breadcrumbs-ring`, `#5508`):** Maintain a fixed-capacity in-memory
   circular breadcrumb ring buffer (`CAPACITY = 25`, `<= 1536 B` serialized) in `@arcward/obs`'s
   main-thread hub, attached **only** to `k: 'error'` records under `r.d.breadcrumbs` after
   `r.d.replay` while guaranteeing total `r.d <= COLLECTOR_MAX_DATA_BYTES (4096 B)`.
5. **Slice 4 (`collector-persist-error-data-json`, `#5509`):** Add additive D1 migration
   `apps/collector/migrations/2026-12-12-error-data.sql` (`ALTER TABLE errors ADD COLUMN data_json TEXT;`),
   scrub and persist `r.d` in `apps/collector/src/routes/obs.ts`, preserve non-null metadata on
   fingerprint conflict upsert, and surface error context/breadcrumbs in `/admin/api/errors`,
   `/admin`, `/_/dev/recent`, and `pnpm logs errors`.

Paul directed that Wave 36 specs and GitHub issues be created first and held for review before any
implementation workers are dispatched.

## Consequences

- **DevTools ergonomics preserved:** Browser DevTools keeps accurate first-party file/line links
  and stack frames because `console.*` is never wrapped.
- **Privacy and rate-limit safety (`docs/design/32-telemetry-privacy.md`):** Browser extensions and
  user DevTools console snippets cannot leak PII into telemetry or exhaust collector rate limits,
  and `@arcward/obs` `consoleSink` can never recurse or double-log.
- **Zero `@arcward/core` contract churn:** `ObsRecord` (`k: 'error'`, `'event'`, `'count'`) already
  supports structured `d` payloads, so all 5 Wave 36 tasks stay strictly outside `packages/core`.
- **Zero network overhead on healthy sessions:** The breadcrumb ring buffer lives purely in memory
  and serializes only when an error record fires.
- **Unblocks `#5454` (`infra-deterministic-crash-replay-link`):** Persisting `errors.data_json` in
  Slice 4 ensures `r.d.replay` traces attached by `hub.ts` survive D1 ingest end to end.
- **No third-party `console.error` capture:** If a future third-party dependency only reports fatal
  failures via `console.error` without throwing or firing a browser-native error event, a separate
  narrowly scoped decision would be needed; today none of our runtime paths require it.

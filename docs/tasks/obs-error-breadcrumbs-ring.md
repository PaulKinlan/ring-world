---
id: obs-error-breadcrumbs-ring
title: "Add zero-cost in-memory error breadcrumb ring buffer in @arcward/obs hub"
milestone: M4
wave: 36
package: packages/obs
owns:
  - packages/obs/src/breadcrumbs.ts
  - packages/obs/src/breadcrumbs.test.ts
  - packages/obs/src/hub.ts
  - packages/obs/src/hub.test.ts
depends_on: []
critical_path: false
size: S
design: [08-performance-and-observability.md, 32-telemetry-privacy.md]
---

## Goal

Attach a compact, scrubbed trail of the last `<= 25` notable events directly to every `k: 'error'` record in `@arcward/obs`'s main-thread hub at zero network cost on healthy sessions and zero `@arcward/core` contract changes (tracked in `#5508`, decision `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`).

> **Hold note:** Held per Paul's instruction (2026-12-12) pending go-ahead before claiming or dispatching. Disjoint from `packages/obs/src/sinks/network.ts` (`#5418`, landed in `8914cf1c7`) and Wave 36 Slice 2a (`obs-native-resource-http-hooks`, `#5506`).

## Consumes

- `packages/core/src/obs.ts` (`ObsRecord` — `k: 'event'` and `k: 'error'` already carry `d?: Record<string, unknown>`)
- `packages/obs/src/batch.ts` (`safeJson`, `utf8Length`)
- `packages/obs/src/scrub.ts` (`scrubText`, `scrubUrl`)
- `packages/obs/src/hub.ts` (`startHub`, `prepareRecords`, `receive`, `COLLECTOR_MAX_DATA_BYTES = 4096`)

## Produces

- `packages/obs/src/breadcrumbs.ts` (`<= 150` LOC):
  - `BREADCRUMB_CAPACITY = 25`
  - `BREADCRUMB_MAX_ENTRY_CHARS = 120`
  - `BREADCRUMB_MAX_BYTES = 1536`
  - `IGNORED_BREADCRUMB_EVENTS: ReadonlySet<string>` — excludes `'obs.start'` and `'loaf'` (high-frequency animation frame dumps)
  - `Breadcrumb`: `{ readonly t: number; readonly th: ThreadId; readonly n: string; readonly d?: string }`
  - `BreadcrumbRing`:
    - `push(record: Extract<ObsRecord, { k: 'event' }>): void` — skips ignored event names (`obs.start`, `loaf`), scrubs event name & compact summary `d` (scrubbing emails, query strings, URLs; truncating `d` to keep each entry `<= ~120` chars without splitting UTF-16 surrogate pairs), and writes into a fixed-capacity circular array (overwriting oldest entry when full, zero unbounded growth).
    - `snapshot(maxBytes?: number): Breadcrumb[]` — returns entries in chronological order (oldest -> newest), trimming oldest entries first if the serialized UTF-8 byte size exceeds `maxBytes` (default `BREADCRUMB_MAX_BYTES = 1536`).
    - `clear(): void` — resets buffer on `hub.stop()`.
  - `attachBreadcrumbsToErrorData(existingData: Record<string, unknown> | undefined, ring: BreadcrumbRing, maxTotalBytes?: number): Record<string, unknown> | undefined`:
    - Preserves all existing keys (including `r.d.replay`, `line`, `col`, `kind`) and never mutates `existingData`.
    - Attaches `breadcrumbs` **after** `r.d.replay` has already been attached, trimming oldest breadcrumbs first until `utf8Length(safeJson(nextData)) <= maxTotalBytes` (`COLLECTOR_MAX_DATA_BYTES = 4096`).
    - If `existingData` alone leaves no room for even 1 breadcrumb (e.g. a `3584 B` crash replay trace), returns `existingData` unchanged without dropping `replay`.
    - If the ring is empty or `existingData` already owns `'breadcrumbs'`, returns `existingData` unchanged.
- `packages/obs/src/hub.ts` (currently 378 LOC, well within `600` LOC ceiling):
  - Instantiates one hub-scoped `BreadcrumbRing` per `startHub()`.
  - In `receive()`, feeds non-noisy `event` records into the ring buffer in arrival order (so events earlier in the same batch are visible to an error later in the same batch, while non-error records are never modified).
  - In `prepareRecords()`, runs crash-replay stripping/attachment first, and then calls `attachBreadcrumbsToErrorData` **only** for `r.k === 'error'` records (even when `allowCrashReplay` is `false` — breadcrumbs are lightweight non-replay diagnostics and work in prod, preview, and dev whenever telemetry or local error sinks run).
  - Calls `ring.clear()` inside `stop()`.
- `packages/obs/src/breadcrumbs.test.ts` & `packages/obs/src/hub.test.ts`:
  - Unit tests covering ring wrap-around at capacity 25, `obs.start`/`loaf` filtering, PII/query/URL scrubbing, surrogate-safe truncation, `<= 1536 B` snapshot cap, `replay` + `breadcrumbs` precedence within `4096 B`, zero breadcrumbs on non-error records, and buffer clearing on `hub.stop()`.

## Steps

1. Write unit tests first in `packages/obs/src/breadcrumbs.test.ts` and extend `packages/obs/src/hub.test.ts` covering:
   - Pushing 40 events retains only the newest 25 in chronological order (`oldest -> newest`).
   - `obs.start` and `loaf` events are ignored; navigation, flag changes, `resource.load_error`, `resource.http_error`, `net.ws_error`, and gameplay/mode events are recorded.
   - Emails, secret query strings, and long strings in `r.d` are scrubbed and bounded to ~`120` chars per entry and `<= 1536` UTF-8 bytes total.
   - Healthy sessions with zero errors send zero extra bytes (no `breadcrumbs` field attached to `event`, `span`, `hist`, or `count` records).
   - When an error fires in `hub.receive()` / `prepareRecords()`:
     - With `allowCrashReplay: false` (prod default), `replay` is still stripped and `r.d.breadcrumbs` is attached cleanly.
     - With `allowCrashReplay: true` and a `3000 B` replay string, `r.d.replay` is preserved intact and `r.d.breadcrumbs` is trimmed (oldest first) so `utf8Length(JSON.stringify(r.d)) <= 4096`.
     - With a `3584 B` replay plus existing metadata leaving zero room for breadcrumbs, `r.d.replay` is kept untouched and `breadcrumbs` is omitted cleanly.
   - `hub.stop()` clears the ring buffer so a subsequent `startHub()` starts clean.
2. Implement `packages/obs/src/breadcrumbs.ts` (`<= 150` LOC).
3. Wire `BreadcrumbRing` into `packages/obs/src/hub.ts` (`receive`, `prepareRecords`, `stop`).
4. Run `pnpm --filter @arcward/obs test` and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- `packages/obs/src/breadcrumbs.ts` is `<= 150` LOC, zero external dependencies, fixed-capacity (`25` entries, `<= 1536 B`), scrubbed via `scrubText`/`scrubUrl`.
- Breadcrumbs attach exclusively to `k: 'error'` records in `packages/obs/src/hub.ts` after `r.d.replay`, strictly honoring `COLLECTOR_MAX_DATA_BYTES = 4096`.
- Healthy sessions incur zero extra network bytes and zero `@arcward/core` changes.
- `pnpm --filter @arcward/obs test` and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-obs-error-breadcrumbs-ring.md`.

## Out of scope

- Persisting `r.d` in collector D1 `errors.data_json` (`collector-persist-error-data-json`, `#5509`).
- Capturing raw DOM clicks, keystrokes, typed text, or console output (violates `docs/design/32-telemetry-privacy.md` and decision `2026-12-12-observability-hardening-no-console-patch`).
- Pure library change with no feature flag needed (respects existing `telemetry` opt-out automatically).

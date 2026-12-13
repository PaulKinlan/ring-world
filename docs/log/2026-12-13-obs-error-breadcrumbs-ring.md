# 2026-12-13 — `obs-error-breadcrumbs-ring` (`#5508`)

## Summary

Implemented a fixed-capacity in-memory error breadcrumb ring buffer in `@arcward/obs` (`packages/obs/src/breadcrumbs.ts`, `149` LOC) and wired it into the main-thread telemetry hub (`packages/obs/src/hub.ts`, `392` LOC), keeping healthy sessions at zero extra network overhead and making zero `@arcward/core` changes.

## Changes

- **`packages/obs/src/breadcrumbs.ts`**:
  - Exported `BREADCRUMB_CAPACITY = 25`, `BREADCRUMB_MAX_ENTRY_CHARS = 120`, `BREADCRUMB_MAX_BYTES = 1536`, `IGNORED_BREADCRUMB_EVENTS = new Set(['obs.start', 'loaf'])`, `Breadcrumb`, `BreadcrumbRing`, and `attachBreadcrumbsToErrorData`.
  - `BreadcrumbRing.push(record)` skips ignored event names (`obs.start`, `loaf`), scrubs URLs (via `scrubUrl`) and free text/emails/query strings (via `scrubText`), truncates `n` and formatted `d` summaries to `<= 120` UTF-16 code units without splitting surrogate pairs, and stores entries in an `O(1)` circular array.
  - `BreadcrumbRing.snapshot(maxBytes = 1536)` emits chronological (`oldest -> newest`) entries bounded to `maxBytes` UTF-8 bytes by dropping oldest entries first.
  - `attachBreadcrumbsToErrorData(existingData, ring, maxTotalBytes = 4096)` attaches `breadcrumbs` only when `ring.size > 0` and `existingData` does not already own `'breadcrumbs'`, never mutates `existingData`, preserves existing metadata (`replay`, `line`, `col`, `kind`, `BigInt` fields), and trims oldest breadcrumbs first to keep `utf8Length(safeJson(nextData)) <= maxTotalBytes` (leaving `existingData` untouched if zero breadcrumbs fit alongside an existing `3584 B` crash replay + metadata).
- **`packages/obs/src/hub.ts`**:
  - Instantiated one hub-scoped `BreadcrumbRing` per `startHub()`.
  - Updated `prepareRecords()` to process records in arrival order: non-noisy `event` records feed `breadcrumbs.push()` (after prod `replay` stripping when `allowCrashReplay` is `false`), and `k: 'error'` records run `stripReplayField` / crash-replay attachment first and then `attachBreadcrumbsToErrorData` within `COLLECTOR_MAX_DATA_BYTES = 4096`. Non-error records never carry `breadcrumbs`.
  - Cleared the ring via `breadcrumbs.clear()` in `stop()`.
- **`packages/obs/src/breadcrumbs.test.ts` & `packages/obs/src/hub.test.ts`**:
  - Added unit tests for circular wrap-around at 25, `obs.start`/`loaf` filtering, URL/email/query scrubbing, surrogate-safe truncation, `1536 B` UTF-8 snapshot cap, arrival-order batch isolation, prod (`allowCrashReplayUpload: false`) attachment, `3000 B` & `3584 B` replay precedence within `4096 B`, zero breadcrumbs on non-error records, and ring reset on `hub.stop()`.

## Verification

- `pnpm --filter @arcward/obs run lint`: passed (`34` files, `0` errors).
- `pnpm --filter @arcward/obs run typecheck`: passed.
- `pnpm --filter @arcward/obs run test:node`: `10/10` test files, `115/115` tests passed (`breadcrumbs.test.ts` `7/7`, `hub.test.ts` `11/11`) in `907 ms`.
- Off-GPU strict check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) and full Chromium strict check recorded on the PR.

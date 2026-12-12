# Session log — #5377 Slice 3: Client-first offline-quiet telemetry sink in `@arcward/obs`

**Date:** 2026-12-12
**Issue:** `#5377` (`Refs #5374`)
**Agent:** Antigravity Gemini (`render-sky`)
**Branch:** `antigravity/feat-5377-obs-offline-backoff`

## Problem

Identified in `docs/reviews/2026-12-12-server-offload-and-offline-audit.md` (`Gap #3`):
`packages/obs/src/sinks/network.ts` kept attempting `fetch('/_/obs')` and `navigator.sendBeacon('/_/obs')` even when `navigator.onLine === false`, did not pause draining or back off exponentially when transient `fetch` failures (`TypeError` rejections / `5xx`) occurred, and did not subscribe to `'online'` / `'offline'` transitions to quietly pause and resume flushing.

## Changes

- **`packages/obs/src/sinks/network.ts`:**
  - Added `isOffline()` guard (`typeof navigator !== 'undefined' && navigator.onLine === false`, wrapped safely against restricted getters):
    - `pump()` aborts before popping batches (`next()`) or invoking `fetch`, keeping unsent telemetry buffered (bounded by `NETWORK_BUFFER_MAX = 20000` drop-oldest-non-errors-first) with zero futile network calls or `stats.failed` inflation.
    - `write()` skips arming `errorTimer` while offline.
    - `send(true)` suppresses `beacon()` while offline (`stats.failed` unchanged); keeps queued records intact across `visibilitychange`/`pagehide` while still open so buffered telemetry flushes once connectivity returns, and releases `groups`/`held` on `close()`.
  - Added bounded exponential backoff (`NETWORK_FAILURE_BACKOFF_MS = 1000` doubling up to `NETWORK_MAX_BACKOFF_MS = 300_000`) on transient `fetch` promise rejections and HTTP `5xx` responses (while preserving `429`/`503` `Retry-After` / `NETWORK_BACKOFF_MS` handling and zero-backoff recovery for `#851`/`#1988` single-sync-throw & malformed mock guards), pausing `draining` immediately on failure so multi-batch queues do not burst-fail, and resetting `failureStreak` on `2xx` success.
  - Subscribed to `globalThis` `'online'` and `'offline'` events (guarded when `addEventListener` is absent or restricted): `'offline'` cancels pending `errorTimer` and halts `draining`; `'online'` advances `onlineEpoch`, clears `'network'` backoff while preserving active `'server'` `429`/`503` `Retry-After` windows, and automatically resumes draining queued telemetry. `close()` idempotently removes both listeners and clears timers.
- **`packages/obs/src/network.test.ts`:**
  - Added unit tests covering `navigator.onLine === false` suppression (`fetch`, `sendBeacon`, `errorTimer`, zero `console.error`/`console.warn`, open `flush(true)` preservation, quiet `'online'` auto-resume), bounded offline queue eviction at `NETWORK_BUFFER_MAX`, capped exponential backoff across rejections and `502` + streak reset on `204` and `'online'` (`429 Retry-After` preserved), `'offline'` mid-drain stop, idempotent `close()` listener removal, and restricted `navigator`/`EventTarget` guards.

## Verification

- `pnpm --filter @arcward/obs exec biome check src/sinks/network.ts src/network.test.ts`: PASS (`2` files, `0` errors).
- `pnpm --filter @arcward/obs run typecheck`: PASS (`tsc --noEmit`).
- `pnpm --filter @arcward/obs run test:node`: `9/9` files, `107/107` tests PASS (`network.test.ts` `20/20` in `67ms`, total `660ms`; includes Part-1 fix `t >= backoffUntil` in `applyBackoff` + expired-`429` -> fetch-rejection -> `'online'` test).
- Off-GPU check (`97f2759eb`): `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 97f2759eb in 130 s` (`repo checks: passed in 5.5 s`, `23/23` Turbo tasks `0` cached: `@arcward/obs`, `@arcward/ui`, `@arcward/audio`, `@arcward/sim`, `@arcward/render`, `@arcward/web`, `@arcward/collector` all lint/typecheck/build/Node tests PASS).
- Final `[chromium-slot]` uncached `TURBO_FORCE=true pnpm check --strict` result on the ready commit is recorded on PR `#5418`.

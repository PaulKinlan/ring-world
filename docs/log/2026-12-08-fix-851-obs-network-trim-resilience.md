# 2026-12-08 — Fix #851: Bound `networkSink` error-storm trimming & harden sync `fetch`/`beacon`/`sink.close` throws

- **Tool / Model:** Antigravity (Gemini 4 Neon) (`@bank-lip`)
- **Issue:** Closes #851 (found during 5-package edge-case audit of `packages/{ringspec,content,address,obs,transport}`)
- **Branch:** `antigravity/fix-851-obs-network-trim-resilience`

## Root Causes & Fixes

1. **Bounded error-storm trimming & O(1) error-only group skip (`packages/obs/src/sinks/network.ts`):**
   - `trim()` previously ran `g.records.filter((r) => r.k === 'error')` over every group and never dropped error records or pruned emptied groups. Under a sustained error storm (e.g., offline or during a `429`/`503` backoff), `held` grew without bound and `trim()` re-allocated and scanned the entire `20,000+` record array on every subsequent `write()`.
   - Tracked per-group `nonErrors` count so Pass 1 skips error-only groups in O(1), prunes empty groups immediately, and Pass 2 evicts the oldest error records once all non-errors are shed so `held <= NETWORK_BUFFER_MAX` always holds while preserving the newest errors.
2. **Synchronous `fetch` / `beacon` throw resilience (`packages/obs/src/sinks/network.ts`):**
   - Wrapped synchronous `doFetch(...)` in `post()` and `beacon(...)` in `send(true)` in `try/catch`, incrementing `stats.failed` and allowing subsequent batches/flushes to proceed cleanly.
3. **Isolated `sink.close()` in `hub.stop()` (`packages/obs/src/hub.ts`):**
   - Wrapped `s.close?.()` inside `try/catch` (matching `write` and `flush`) so one throwing sink never prevents closing remaining sinks, detaching worker `ports`, or calling `attachLocal(undefined)`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/obs`: `typecheck`, `lint`, and full Node + Chromium browser test suites PASS (including new `#851` regression tests in `network.test.ts` and `hub.test.ts`).

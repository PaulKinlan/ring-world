# Session log: harden `@arcward/obs` telemetry safety & browser-source guards (`2026-12-09`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-obs-hardening-guards`
- **Issue / Refs:** `Refs #145, #181, #505, #730, #851, #916, #1003, #1659`

## Audit Findings & Fixes

1. **`packages/obs/src/scrub.ts` & `scrub.test.ts` (`20/20`):**
   - Added runtime non-string guards across `scrubText`, `scrubUrl`, `scrubContextAddress`, and `scrubStack`.
   - Stripped URL userinfo credentials (`scheme://user:pass@host`) on malformed URL fallbacks in `scrubUrl`/`scrubContextAddress`/`scrubStack`, protocol-relative origins (`//host/...`), and nested `?secret` tails inside kept `WORLD_QUERY_KEYS` values.
   - Avoided splitting UTF-16 surrogate pairs at `MAX_MSG` (`500`) in `scrubText` and bounded individual stack frame lines to `512` characters in `scrubStack`.
2. **`packages/obs/src/batch.ts` & `batch.test.ts` (`8/8`):**
   - Bounded `shrink()` field sizes (`src <= 500`, `event.n <= 200`, safe string coercion on malformed `msg`/`n`) and dropped sparse `null`/`undefined` record entries safely in `splitBatches`.
3. **`packages/obs/src/hist.ts` & `hist.test.ts` (`6/6`):**
   - Guarded `Hist.percentile(q)` geometric interpolation against floating overflow on extreme magnitudes (`1e308`), keeping return values finite and `<= this.max`.
4. **`packages/obs/src/sinks/network.ts` & `network.test.ts` (`14/14`):**
   - Made `429`/`503` `res.headers?.get?.('retry-after')` lookup null/exception-safe inside `post()` so headerless/mock `Response` objects never stall `inFlight`/`idle()`.
   - Guarded `safeNow()` against clock exceptions/`NaN`, clamped stale `backoffUntil - tNow` windows on backward clock jumps to `<= MAX_BACKOFF_MS` (`5 min`), skipped empty/`null` record writes without creating empty groups, and unref'd `errorTimer`.
5. **`packages/obs/src/recorder.ts`, `gpu.ts`, `recorder.test.ts` (`17/17`) & `gpu.browser.test.ts` (`1/1`):**
   - Wrapped `local(records)` delivery in `try/catch`, guarded `flushObs` re-entrancy (`MAX_FLUSH_DEPTH = 4`) and emergency `errorFrom` buffer cap (`RECORD_CAPACITY * 2 = 2048`), reset `lastHistFlush` on backward `perf.now()` jumps, guarded non-finite `perf.now()` in `obs.begin`, and hardened `errorRecord` for `Object.create(null)` + throwing `[Symbol.toPrimitive]`, throwing `Error` property getters, and `BigInt` payloads.
   - Guarded `watchDevice(device)` against throwing `ev.error` property getters and `undefined` `device.lost` info.
6. **`packages/obs/src/hub.ts`, `browser-sources.ts`, `hub.test.ts` (`9/9`), `browser-sources.test.ts` (`4/4`), & `hub.browser.test.ts` (`4/4`):**
   - Guarded `addPort` `onmessage` against non-array `m.records` / `null` record items, deduplicated `addSink`, clamped `setContext` timestamps monotonically (`>= prevFrom`) against backward wall-clock steps, and wrapped per-port teardown in `hub.stop()`.
   - Filtered `__proto__`/`constructor`/`prototype` and non-finite numeric fields in `reportData()`, wrapped `ro.disconnect()` in `observeReports()`, guarded non-finite `loaf`/`navigation` timings, and isolated each `po.disconnect()` in `observePerformance()` so one throwing observer cannot leak sibling observers.
7. **`packages/obs/src/unclean-exit/watch.ts`, `watch.test.ts` (`11/11`), & `watch.browser.test.ts` (`4/4`):**
   - Rejected array markers and oversized `session > 256` in `parseMarker`, filtered `__proto__`/`constructor`/`prototype` keys and capped `memory` keys (`<= 32`), guarded empty `tabId`, unref'd heartbeat/recheck timers, and guarded non-finite `now()` in `checkWithoutLocks` against `setTimeout(..., NaN)`.

## Verification

- `pnpm exec biome check --write packages/obs/src`: **PASS** (`Checked 28 files in 15ms. No fixes applied.`, `0` warnings).
- `pnpm --filter @arcward/obs exec tsc --noEmit`: **PASS**.
- `pnpm --filter @arcward/obs exec vitest run`: **PASS** (`12/12` files — `9` Node + `3` Chromium `chromium-isolated`, **`99/99`** tests in **`2.65s`**, including `obs.span, no sink: 6.06 ns/call` vs `50 ns` budget and `unclean-exit heartbeat: 0.0045 ms/s` vs `0.05 ms/s` budget).
- `pnpm exec turbo run typecheck lint --affected`: **PASS** (`24/24` tasks).
- `pnpm --filter @arcward/web run build`: **PASS** (`737 ms`).
- `node tools/check/src/cli.ts`: run cleanly before commit (see commit check).

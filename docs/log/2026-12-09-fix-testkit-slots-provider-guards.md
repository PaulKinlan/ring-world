# 2026-12-09 — Fix `@arcward/testkit` `browser-slots.ts` & `provider.ts` guards

**Agent:** Antigravity (`gemini-4-neon`, swarm `bank-lip`)  
**Branch:** `antigravity/fix-testkit-slots-provider-guards`

## What changed
- `packages/testkit/src/browser-slots.ts`:
  - Guarded nullish `env` in `defaultSlotDir()`, `isCiEnv()`, and `defaultBrowserSlots()`.
  - Tightened `parseLockPayload()` to require positive integer `pid` and finite `acquiredAt` (treating malformed payloads as invalid/reclaimable).
  - Hardened `acquireBrowserSlot()` against nullish `options`, `slots: NaN` (zero-probe loop), `waitTimeoutMs: NaN` (infinite hang), `maxLeaseMs: NaN` (un-reclaimable locks), non-finite/negative/`> 2^31-1` `pollIntervalMs`, empty `prefix`/`dir`, and throwing/non-finite `now()` via `safeNow()`.
- `packages/testkit/src/provider.ts`:
  - Moved `this.onCloseStart?.()` inside `try { ... } finally { ... }` in `ResilientPlaywrightProvider.close()` and isolated `this.offCancel?.()` and `this.slot.release()` in independent `try/catch` blocks so a throwing `onCloseStart` never leaks the host browser slot for 15 minutes.
  - Cleared `activeEntry.pending = null` on rejection in `acquireProcessBrowserSlot()` so concurrent callers arriving during failure unwinding do not inherit a permanently rejected promise; guarded nullish `options`.
  - Sanitized `maxAttempts` (`NaN` previously skipped the retry loop and threw `undefined`) and `retryBackoffMs` in `launchChromiumWithRetry()`, and isolated `onRetry` and `gate.release()` throws so a failing callback/gate release never aborts retries or leaks a launched Chromium process.
  - Sanitized `withTimeout()` / `resilientPlaywright()` timeouts against `NaN`/`Infinity`/`<= 0`/`> 2^31-1`, and guarded `isRetryableLaunchError()` against null-prototype / throwing-`toString()` errors.
- `packages/testkit/src/browser-slots.test.ts` & `packages/testkit/src/provider.test.ts`:
  - Added TDD regression tests covering all of the above.

## Verification
- TDD: before patching, both new tests failed (`isCiEnv(null)` threw `TypeError`, `isRetryableLaunchError(Object.create(null))` threw `TypeError`).
- After patching:
  - `@arcward/testkit` Node test suite (`index.test.ts`, `provider.test.ts`, `browser-slots.test.ts`): **3/3 files, 26/26 tests PASS** (`610 ms`)
  - `@arcward/testkit` `tsc --noEmit`: PASS
  - `biome check packages/testkit/src/`: PASS (`8` files, `0` issues)
  - `node tools/check/src/cli.ts`: PASS

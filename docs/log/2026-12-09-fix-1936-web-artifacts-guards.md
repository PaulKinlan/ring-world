# 2026-12-09 — Fix #1936 (`apps/web/src/artifacts/` concurrent store.flush() serialization, onRingChange flush/guards, KeyY/offView guards & isolated stop())

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `#1936`
**Branch:** `antigravity/fix-1936-web-artifacts-guards`

## What changed

1. **Concurrent `flush()` serialization (`apps/web/src/artifacts/store.ts`):**
   - Serializes concurrent `flush()` calls via `inFlightFlush` and drains in a `while (pending.size > 0)` loop so `stop()`'s `store.flush().finally(() => store.dispose())` waits for any active OPFS/IDB write instead of returning early and closing `openDb` mid-transaction; wraps `openDb.close()` in `try/catch`.
2. **Ring-switch flush/guards, hotkey & `offView` hardening, isolated `stop()` (`apps/web/src/artifacts/boot.ts`):**
   - Flushes pending saves (`void store.flush()`) on `onRingChange()` (and on `stop()` even for injected stores), preserves finite `next.look`/`next.timeS`, validates `isFinitePos(next.spawn)`, and handles missing `next.spec` cleanly.
   - Checks `isEditableTarget(doc?.activeElement)` in `shouldIgnoreArtifactHotkey()` and calls `app.exitPointerLock?.()` when opening the composer via `KeyY`.
   - Guards `isFinitePos(m.pos)` and finite `m.look` in `offView` & initial hydration, guards `horizontalDistSq()` against degenerate `circumferenceM <= 0`, and isolates `chimeAudio?.stop()` in `try/catch` inside `stop()` so audio context close, store flush, and inactive panel dispatch always run.
3. **Tests (`apps/web/src/artifacts/store.test.ts`):**
   - Added deterministic regression test verifying concurrent `flush()` waits on an in-flight slow OPFS write before resolving and `shouldIgnoreArtifactHotkey()` ignores editable `doc.activeElement`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS
- `./node_modules/.bin/biome check`: PASS (`3` files, `0` issues)
- `./node_modules/.bin/vite build apps/web`: PASS
- Node Vitest `src/artifacts/store.test.ts` + `src/flags/physical-artifacts.test.ts`: PASS (`2/2` files, `8/8` tests, `1.09 s`)
- Chromium Vitest `src/flags/physical-artifacts.browser.test.ts`: PASS

# Fix #393: Phone bench lock release, dynamic duration label, and Copy Run ID button

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #393 (`apps/web/src/bench/phone/`)
- **Branch:** `antigravity/fix-393-phone-bench-ux`
- **Contracts changed:** None.

## Changes
- `apps/web/src/bench/phone/locks.ts`: extracted `acquirePhoneLocks()` encapsulating fullscreen, screen wake lock, and sideways orientation lock requests and returning an idempotent `release()` handle (no module-level mutable sentinel). `release()` invokes wake-lock `.release()`, `screen.orientation.unlock()`, and `document.exitFullscreen()` (only when granted and currently in fullscreen) inside `try/catch` + `Promise.allSettled` so one rejection never skips releasing the remaining locks.
- `apps/web/src/bench/phone/entry.ts`: calls `await locks.release()` in a `finally` block before presenting either `view.showReport` or `view.showError`, and passes `durationS` into both `view.showStart(durationS, ...)` call sites.
- `apps/web/src/bench/phone/view.ts`:
  - Updated `PhoneView.showStart(durationS, onStart)` so both the start button (`Start the <N> second run`) and intro sentence (`for <N> second(s)`) reflect `?benchDuration`.
  - Added a 1-tap `Copy run id` button (`data-phone="copy-run"`) inline beside the run id with optional `PhoneViewOptions.copyText`, sequence/connection guards around the async write and 2 s reset timer (`Copied` / `Copy failed`), and automatic text selection of the run id when clipboard access fails.
- Added unit tests in `apps/web/src/bench/phone/locks.test.ts` and expanded browser assertions in `apps/web/src/bench/phone/phone.browser.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web typecheck`, `lint`, and `build`: PASS
- `pnpm --filter @arcward/web exec vitest run src/bench/phone/locks.test.ts`: PASS
- Full browser suite (`phone.browser.test.ts` and affected checks) verified on GitHub Actions CI `check` (keeping the Mac GPU lock queue undisturbed).

## Round 2 (Copilot review feedback)
- `apps/web/src/bench/phone/view.ts`: stopped rounding `durationS` to one decimal inside `formatDurationSeconds` so sub-0.1 s `benchDuration` values (e.g. `0.04`) display accurately instead of `0`, with pluralization driven directly from `durationS === 1`.
- `apps/web/src/bench/phone/phone.browser.test.ts`: added regression assertion for `view.showStart(0.04, ...)`.

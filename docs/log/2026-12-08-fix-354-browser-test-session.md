# 2026-12-08 — Fix #354: resilient concurrent browser test sessions in `@arcward/testkit`

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** #354 (`tests: browser test runs fail at random with "Failed to connect to the browser session" when several agents test at once`)
- **Branch:** `antigravity/fix-354-browser-test-session`
- **PR:** #438

## Root cause

Reproduced locally on macOS (14-core Apple Silicon, Playwright Chromium 1255 `Google Chrome for Testing`) by launching 10–14 concurrent `vitest run` processes with `DEBUG=vitest:browser*,pw:browser`:

1. **Unguarded parallel Chromium prewarming:** `@vitest/browser-playwright`'s `playwright()` provider defines a `prewarm` hook that spawns a full `Google Chrome for Testing` process per Vitest process during server setup, firing 10–14+ launches within ~300 ms while Node test workers saturate CPU cores.
2. **Playwright 180 s default launch timeout > Vitest 60 s `connectTimeout`:** Under concurrent startup contention (~5–10% of launches; reproduced on `packages/ui` in a 10-way run and `packages/sim` `pid=16397` in a 14-way run), a spawned Chromium process deadlocks during startup (`<launched>` -> never connects to CDP) or during its first `newPage()` GPU/renderer initialization (`--no-startup-window` defers GPU/renderer init until the first page). Because Playwright's default `launch` timeout is 180 s and Vitest calls `page.goto(url, { timeout: 0 })`, Vitest hits its 60 s `connectTimeout` (`Failed to connect to the browser session ... within the timeout`) and then hangs `close()` for another 30 s (`The browser did not close within 30000ms`).
3. **Per-package tab fan-out:** On a 14-core host, Vitest opens up to 12 browser tabs per package (`min(12, availableParallelism)`), multiplying renderer and Metal GPU processes across concurrent packages and agents.

## Changes (strictly inside `packages/testkit/**` + this log)

- `packages/testkit/src/browser-slots.ts`:
  - Cross-process slot semaphore backed by atomic lock files (`O_CREAT | O_EXCL`) in a shared host directory (`/tmp/arcward-testkit-browser-slots-<uid>` on POSIX so direct `vitest` and `turbo` runs with stripped `TMPDIR` coordinate on the same directory; `os.tmpdir()` on Windows; overridable via `ARCWARD_BROWSER_SLOT_DIR`).
  - Defaults to `DEFAULT_BROWSER_SLOTS = 3` (matching CI's `--concurrency=3`, overridable via `ARCWARD_BROWSER_SLOTS`).
  - Race-free stale lock reclamation (per-slot `.reclaim` mutex checking dead PID via `process.kill(pid, 0)`, expired leases, and a 5 s grace period for partial writes), token-verified release so delayed releases cannot unlink another holder's lock, and synchronous `process.once('exit', ...)` cleanup.
- `packages/testkit/src/provider.ts`:
  - `resilientPlaywright()` wraps `@vitest/browser-playwright`'s `playwright()` provider:
    - Omits `prewarm` so Chromium never launches outside the slot semaphore.
    - Acquires a cross-process browser slot inside `providerFactory` — **before** Vitest calls `_openBrowserPage` and **before** `connectTimeout` begins ticking — so queued packages and concurrent agents never time out waiting for a busy host.
    - Launches Chromium and runs a bounded post-launch readiness probe (`probeBrowserReady`: `newContext -> newPage -> evaluate(() => 1) -> close`, 15 s timeout) behind a short-lived cross-process `launch-gate` (1 at a time), with a 20 s launch timeout and up to 3 attempts on transient startup/GPU deadlocks (fail-fast on deterministic missing-executable/permission errors).
    - Bounds `openPage` (30 s per attempt, 2 attempts, replacing a wedged browser when no other sessions are open) and `close` (10 s bounded dispose with `keepWarm: false`) so slots are always released promptly.
- `packages/testkit/src/browser.ts` & `packages/testkit/src/index.ts`:
  - Wires `resilientPlaywright({ launchOptions })` into `browserTest()`.
  - Caps browser project `maxWorkers` to `4` with `sequence: { groupOrder: 1 }` (Node tests run first at full parallelism; browser tests run after without fighting Node worker CPU load).
  - Sets `browser.connectTimeout = 90_000`.
- `packages/testkit/src/browser-slots.test.ts`, `packages/testkit/src/provider.test.ts`, `packages/testkit/src/index.test.ts`:
  - Unit tests for env parsing, PID liveness, stale/expired lock reclamation, token-verified release, cancellation/timeout, launch retry/probe/fatal classification, and an 8-child-process concurrency stress test verifying peak concurrency <= slot cap and zero leftover locks.

## Measurements & Checks

All checks run locally on macOS (14-core Apple Silicon, Playwright Chromium 1255):

- **Baseline reproduction (before fix):**
  - 10-package concurrent run: **1/10 failed** (`packages/ui`, 104.3 s, `Failed to connect to the browser session` + `The browser did not close within 30000ms`).
  - 14-package concurrent run (attempt 1): **1/14 failed** (`packages/sim` `pid=16397`, 103.5 s, exact same error).
  - 14-package concurrent run (attempt 2, lucky pass): 14/14 passed in **41.5 s**.
- **After fix:**
  - `pnpm --filter @arcward/testkit typecheck` — passed (0 errors).
  - `pnpm --filter @arcward/testkit lint` — passed (11 files, 0 issues).
  - `pnpm --filter @arcward/testkit test` — **4/4 files, 25/25 tests passed** in 1.43 s (including 8-process slot stress test, concurrent `openPage` browser-replacement deduplication, `close()`-during-relaunch disposal, mutex-coordinated release/reclaim, and multi-project `slots=1` regression test).
- **Follow-up filed:** #448 (`turbo: pass through ARCWARD_BROWSER_SLOTS and ARCWARD_BROWSER_SLOT_DIR in globalPassThroughEnv`, keeping this PR strictly scoped to `packages/testkit/**`).
  - 14-package concurrent run (all 14 browser packages simultaneously): **14/14 passed, 0 failed** in **36.0 s** (faster than even the lucky 41.5 s baseline).
  - 28-package concurrent stress run (2× all 14 browser packages simultaneously, simulating two agents running `pnpm check:all` at once): **28/28 passed, 0 failed** in **80.5 s**, `0` leftover lock files in `/tmp/arcward-testkit-browser-slots-*`.
  - Full `pnpm check`: `repo checks passed: layers, imports, determinism, task files, wgsl`; Turbo **54/54 tasks successful** (35 executed fresh across all 19 affected packages incl. all browser suites, 19 cached) in **47.7 s**.

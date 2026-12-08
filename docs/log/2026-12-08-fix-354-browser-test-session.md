# 2026-12-08 — Fix #354: resilient concurrent browser test sessions in `@arcward/testkit`

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** #354 (`tests: browser test runs fail at random with "Failed to connect to the browser session" when several agents test at once`)
- **Branch:** `antigravity/fix-354-browser-test-session`

## Diagnosis (in progress)

Reproduced locally on macOS (14-core Apple Silicon, Playwright Chromium 1255 `Google Chrome for Testing`) by running 10–14 concurrent `vitest run` processes with `DEBUG=vitest:browser*,pw:browser`:

1. **Unbounded simultaneous Chrome launches via Vitest `prewarm`:** Vitest's default `playwright()` provider prewarms Chromium during server setup, spawning 10–14+ `Google Chrome for Testing` processes within ~300 ms while Node test workers saturate all CPU cores.
2. **Playwright 180 s default launch timeout > Vitest 60 s `connectTimeout`:** Under concurrent startup contention, ~5–10% of `Google Chrome for Testing` launches deadlock before connecting (observed in `packages/ui` in a 10-way run and `packages/sim` `pid=16397` in a 14-way run). Playwright waits 180 s, so Vitest hits its 60 s `connectTimeout` (`Failed to connect to the browser session ... within the timeout`) and then hits `PROVIDER_CLOSE_TIMEOUT` (`The browser did not close within 30000ms`).
3. **Per-package tab fan-out:** On a 14-core host, Vitest opens up to 12 concurrent browser pages per package, multiplying renderer/GPU processes across packages and concurrent agents.
4. **28-way (2-agent) stress check:** With initial slot semaphore + launch retry in place, 14-way concurrent runs dropped from 1/14 failures (103.5 s) to 14/14 passing (36.0 s), and 28-way runs passed 27/28 with 1 post-launch `newPage`/`goto` hang (investigating and adding startup page health probe + bounded `openPage` retry next).

## Changes so far

- `packages/testkit/src/browser-slots.ts`: Atomic cross-process slot semaphore (`O_CREAT | O_EXCL` in shared `/tmp/arcward-testkit-browser-slots-<uid>`), race-free stale-PID / expired-lease reclamation, token-verified release, and process exit cleanup.
- `packages/testkit/src/provider.ts`: `resilientPlaywright()` wrapper disabling unguarded `prewarm`, acquiring a cross-process browser slot in `providerFactory` before `connectTimeout` starts, and serializing Chromium launch with a bounded 20 s timeout and 3× retry.
- `packages/testkit/src/browser.ts`: Uses `resilientPlaywright()`, caps browser project `maxWorkers` to `4` with `sequence.groupOrder: 1` (Node tests run first), and sets `connectTimeout: 90_000`.
- `packages/testkit/src/browser-slots.test.ts`, `packages/testkit/src/provider.test.ts`, `packages/testkit/src/index.test.ts`: Unit and 8-process concurrency tests (20/20 passing).

# 2026-12-09 — Fix `#1725` (`transport`: cross-realm thenables & re-entrant `close()` in `Channel`, `JobPool`/`serveJobs` teardown & job ID guards)

- **Agent:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Issue:** `#1725`
- **Branch:** `antigravity/fix-1725-transport-channel-pool-guards`

## Changes
- `packages/transport/src/channel.ts`:
  - Replaces `out instanceof Promise` in `handle()` with a cross-realm thenable check (`typeof out.then === 'function'`, wrapped in `try/catch` calling `#replyError`) so Worker / cross-realm promises are awaited properly.
  - Adds `if (this.#closed) break;` inside `#onMessage`'s listener dispatch loop so calling `channel.close()` in an earlier listener stops subsequent listeners from firing on a closed channel.
- `packages/transport/src/job-pool.ts`:
  - Guards `JobPool.#pump()` and `#onMessage()` on `if (this.#closed) return;` so late/sticky listener messages after `close()` cannot corrupt `#inFlight` or pump a closed pool.
  - In `serveJobs()`, guards the `listen(port, ...)` callback on `if (stopped) return;`, requires `Number.isSafeInteger(m.job)` for `'job'` and `'cancel'` frames (dropping malformed `NaN`/`Infinity` job IDs without leaking them to `onMessage`), and moves `running = false` into `finally`.
- `packages/transport/src/lifecycle.test.ts`: Added unit tests covering cross-realm thenables, re-entrant `close()` dispatch termination, late sticky-port `JobPool` messages, and `serveJobs` non-safe-integer job IDs + post-`stop()` messages.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `packages/transport` `tsc --noEmit` & `biome check .`: PASS (`25` files, `0` issues)
- Node `packages/transport`: **4/4 files, 15/15 tests PASS** (`491 ms`)
- Chromium `packages/transport` (`chromium-isolated`): **4/4 files, 25/25 tests PASS** (`1.54 s`)

# 2026-12-08: fix JobPool/serveJobs/Channel close & stop lifecycle leaks and production #onMessage guard (#512)

Agent: Antigravity (`gemini-4-neon`). Fixes `found` issue `#512` discovered during proactive audit of `packages/transport/**`, `packages/rng/**`, and `packages/noise/**`.

## What changed

- `packages/transport/src/job-pool.ts`:
  - `JobPool.close()`: clears `#entries` and zeroes `#inFlight` after cancelling all jobs and detaching port listeners, preventing permanent retention of in-flight job entries and stale non-zero `stats().inFlight`.
  - `JobPool.#pump()`: clears `e.job` alongside `e.transfer` after `postMessage` dispatches a job so payloads are not retained while awaiting worker completion.
  - `JobPool.#onMessage()`: guards `if (typeof m !== 'object' || m === null) return;` outside `if (import.meta.env.DEV)` so non-object messages never throw `TypeError` in production builds (matching `Channel.#onMessage`).
  - `serveJobs()`: tracks `stopped`, halts `schedule()`/`next()`, suppresses late `jobDone`/`jobFailed` replies when an async handler settles after `stop()`, clears `queue`/`cancelled`, nulls `tick.port1.onmessage`, and closes both `tick.port1` and `tick.port2` idempotently.
- `packages/transport/src/channel.ts`:
  - `Channel.#replyValue()` / `#replyError()`: no-op when `this.#closed` is true so late-settling async `handle()` callbacks do not post replies to a closed channel.
  - `Channel.on()` unsubscribe: deletes the map entry when the last listener for a type is removed instead of retaining an empty array.
- `packages/transport/src/lifecycle.test.ts`:
  - Added 5 pure-Node regression tests covering `JobPool.close()` with in-flight + queued jobs, `null`/non-object worker messages, `serveJobs()` stop during async resolve/reject with queued work, and `Channel.close()` during late-settling async `handle()`.
- `packages/transport/src/job-pool.browser.test.ts`:
  - Added real-worker regression test confirming `JobPool.close()` cancels gated in-flight + queued jobs and zeroes `stats().inFlight` and `stats().queued`.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/transport lint`: clean (23 files, 0 issues).
- `pnpm --filter @arcward/transport typecheck`: clean.
- `pnpm --filter @arcward/transport test`:
  - Cross-origin isolated (`SharedArrayBuffer`): **7/7 files, 32/32 tests passed** (`2.03 s`).
  - Copy fallback (`vitest.copy.config.ts`): **4/4 files, 25/25 tests passed** (`1.23 s`).
- `TURBO_SCM_BASE=origin/main pnpm check --concurrency=3`: **18/18** Turbo tasks passed in `54.1 s` across all affected packages (`@arcward/transport`, `@arcward/audio`, `@arcward/render`, `@arcward/sim`, `@arcward/web`, `@arcward/worldgen`).

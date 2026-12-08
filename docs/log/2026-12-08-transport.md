# 2026-12-08: transport (Claude, Opus 5.5)

Task `transport`, issue #19, wave 1, critical path. Paul approved starting wave 1.

## Done

All inside `packages/transport/`:

- `Channel<In, Out>`: `send`, `on` (several listeners per type), `request` with id-matched
  replies, `timeoutMs` and `AbortSignal`, and on the answering side `handle` (return value,
  thrown error or `withTransfer(value, buffers)` becomes the reply) and `reply`. Dev-only
  check of `v === 1`, a string `type` and, when given, the list of known types, behind
  `import.meta.env.DEV` so production builds drop it. `send` allocates nothing beyond the
  message; `request` puts a `rid` number on the message object itself rather than copying it.
- `JobPool<Job, Result>` + `serveJobs`: queue is an indexed binary heap (so `reprioritise`
  and `cancel` are O(log n)), lower priority number first, ties first come first served,
  `maxInFlightPerWorker` per port, least-loaded worker gets the next job. `cancel` rejects
  with `CancelledError` (pre-handled, so it never reaches obs as an unhandled rejection),
  and for a job already sent tells the worker, which skips it if it has not started
  (`stats().skipped`). The worker side runs one job per task, so a cancel that arrives
  meanwhile is seen. Also `broadcast` for `setRing`, and `stats()` with `failed` and
  `skipped` added to the four in the task file.
- Snapshots: `createSnapshotBuffer`, `SnapshotWriter`, `SnapshotReader`, the same calls
  with shared memory or copies over a port. They take core's layout functions directly
  (`w.write(writeView, state)`, `r.read(readView, out)`).
- `AGENTS.md` explains the API and the one-writer rule.

## Tests

Chromium, real workers, run twice by `pnpm test`: isolated (17 tests incl. a node heap
test) and not isolated (16). Covers request/response ids out of order, remote errors,
timeouts, abort before and after sending, detached buffers after transfer, dev message
checks, close, pool priority order with reprioritise and cancel, worker-side skip, result
transfer, broadcast, failing jobs. Snapshot stress: a worker writes a 61-word record with a
checksum flat out (about 3 million writes in 0.8 s) while the main thread reads for 0.3 s:
0 torn reads in about 60,000. As a control, the same test with the seqlock bypassed saw
about 30% torn reads, so the test does catch tearing. Copy mode: 5,000 copies, 0 torn.

## Bench (`pnpm bench`, headless Chromium in the cloud container, software everything)

| | isolated | not isolated |
|---|---|---|
| `send`/`on` round trip main↔worker, p50 / p95 / p99 | 40 / 60 / 80 µs | 100 / 100 / 200 µs* |
| `request` round trip, p50 / p95 / p99 | 45 / 65 / 85 µs | 100 / 100 / 200 µs* |
| 1,000 `submit` | 0.76 ms (0.8 µs/job) | 0.80 ms |
| `reprioritise` all 1,000 | 0.72 ms | 0.70 ms |
| `cancel` 250 queued | 1.4 ms (mostly building the error objects) | 1.2 ms |
| drain 750 trivial jobs on 4 workers | 15.8 ms (21 µs/job end to end) | 20.3 ms |
| view snapshot write | 0.5 µs | 3.4 µs (copy + post) |

\* Without isolation the browser coarsens `performance.now()` to 100 µs, so those round
trip numbers are only an upper bound.

Scheduling overhead is well under 1 ms per frame even with 1,000 jobs queued.

## Notes for other tasks

- Core's `GenRequest` messages carry `job` and `priority`; the pool puts its own envelope
  (`{ type: 'job', job, payload }`) around any payload and owns the id and priority, so
  render can send `genTile` as the payload with those two fields unused, or a later
  `contract` PR can drop them. The pool's `cancel { job }` is the same shape as core's.
- Replies use the reserved message type `$reply`; do not name a game message that.
- Pass `self as unknown as PortLike` for a worker's own scope.

## Left unfinished

- WebSocket transport (out of scope, multiplayer).
- No `close` detection when a worker dies: a dead worker's in-flight jobs never settle.
  The app shell should restart the pool if a worker errors.

# @arcward/transport

Typed ports, request/response, the job pool, and shared-memory snapshots with a copy fallback.

- **Layer:** 3. May depend only on packages of a lower layer: `@arcward/core`.
- **Tasks:** `transport` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test transport
```

or, from this folder, `pnpm vitest run`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.

## How to use it

- **`Channel<In, Out>`** wraps one port end (`MessagePort`, `Worker`, or a worker's `self`).
  `send`, `on`, `request` (id-matched reply, optional `timeoutMs` and `signal`), and on the
  other side `handle` or `reply`. One Channel per port end. Replies use the reserved type
  `$reply`. In development builds every incoming message is checked for `v: 1`, a string
  `type`, and (if you pass `types`) a known type; production builds skip the check.
- **`JobPool<Job, Result>`** (render side) and **`serveJobs`** (worker side). Lower
  priority number runs first; equal priorities run in submission order. `reprioritise`
  works until a job is sent; `cancel` drops a queued job, or tells the worker to skip it if
  it has not started. A cancelled job's promise rejects with `CancelledError` and never
  shows up as an unhandled rejection. `broadcast` sends one message (such as `setRing`) to
  every worker.
- **Snapshots.** `createSnapshotBuffer(bytes)` gives a `SharedArrayBuffer` when the page is
  cross-origin isolated, otherwise a plain `ArrayBuffer`. `SnapshotWriter.write(layoutWrite,
  state)` writes through core's seqlock and, in copy mode, posts a copy to its ports.
  `SnapshotReader.read(layoutRead, out)` reads either way; in copy mode feed it with
  `listen(port)` or `receive(msg)`.

## The one-writer rule

Every snapshot buffer has exactly **one writer thread**, named in its layout file in
`@arcward/core` (`InputSnapshot`: main; `ViewSnapshot`: sim). Only that thread creates a
`SnapshotWriter` for it. Everyone else uses a `SnapshotReader`. The seqlock that stops
readers seeing half a write only works with a single writer: a second writer can make the
counter even while a write is still going on, and readers would then accept torn values.
If two threads need to change the same state, one of them sends a message to the owner,
which writes it.

## Tests and bench

`pnpm test` runs the browser tests twice: cross-origin isolated (`vitest.config.ts`) and
not (`vitest.copy.config.ts`, the copy fallback). `pnpm bench` prints round trip and job
pool numbers for both; record them in your log. Test workers live in `src/test-workers/`.

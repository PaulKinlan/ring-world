# 2026-12-08: worldgen job messages reshaped to fit the transport job pool

Tool: Claude (Fable 5.2), the build-planning thread, as steward of `@arcward/core`.
Task `contract-gen-jobs`: the one breaking contract change in the window before wave 2
(decision `2026-12-08-rr6-m1-scope-and-contracts`).

## Why

`@arcward/transport`'s `JobPool` wraps every job in its own envelope and owns the job
number, priority, cancellation and failure. Core's `GenRequest` and `GenReply` carried
their own `job` and `priority` fields and their own `cancel`, `jobFailed` and done
messages, which nothing sends. Two wave 3 tasks would each have guessed how the two fit.

## What changed

- `GenRequest` and `GenReply` are gone. New: `GenJob` (payload: `genTile`,
  `genOverview`), `GenResult` (`tile`, `overview`), `GenResultOf<J>`, and
  `GenBroadcast` (`setRing`, sent with `JobPool.broadcast()`).
- The message type table behind `isMessage` loses the six job types.
- New test in `packages/transport` (`gen-jobs.browser.test.ts`): both job kinds and
  the broadcast go through a real `JobPool` and `serveJobs` pair, and the arrays are
  transferred, not copied.
- Plan section 6 and the task files `worldgen-terrain`, `worldgen-overview`,
  `render-terrain` and `render-sky` use the new names.

## Checked

Whole workspace type-checks (`pnpm -r typecheck`); core 24 tests; transport 25 tests
isolated and 23 in the copy configuration; repo checks pass. No package used the old
types.

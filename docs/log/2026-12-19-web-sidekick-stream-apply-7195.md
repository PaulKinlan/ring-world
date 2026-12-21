# Sidekick streamed step application (`web-sidekick-stream-apply`, #7195)

Contributor: `[antigravity sidekick-stream]`.

## Summary

Implemented incremental NDJSON build-step streaming and application under
`apps/web/src/sidekick/stream/` for design 77 §2 (`?flags=sidekick-build`, requiring `sidekick`):

- `apps/web/src/sidekick/stream/ndjson.ts` — Streaming NDJSON line reader over
  `ReadableStream<Uint8Array>` and `AsyncIterable<Uint8Array | string>`. Handles arbitrary
  mid-line and multi-byte UTF-8 chunk boundaries, LF/CRLF normalization, empty line skipping,
  bounded per-line buffering (`DEFAULT_MAX_LINE_CHARS = 256 KiB`, discarding oversized lines
  without unbounded memory growth and resuming on subsequent lines), and immediate `AbortSignal`
  cancellation (cancelling stalled stream readers and closing async iterators).
- `apps/web/src/sidekick/stream/apply.ts` — Per-step JSON parsing and strict validation
  (`validateBuildStep`, enforcing shape, allowed per-op keys, and the 24 KiB `layout_script`
  source cap), immediate incremental step application on arrival before stream EOF, live job
  progress updates via `jobSink`/`onProgress`, skip-and-count resilience for malformed JSON,
  oversize lines, invalid steps, rejected steps, and throwing appliers, fatal-error handling,
  and `sidekick.job.*` metrics emission (`sidekick.job.first_reply_ms`,
  `sidekick.job.first_change_ms`, `sidekick.job.ms`, `sidekick.job.steps`,
  `sidekick.job.skipped`) through `@arcward/obs` (or an injected `StreamObsRecorder`).
- `apps/web/src/sidekick/stream/contract-mirror.ts` — Isolated temporary local mirror matching
  `docs/tasks/contract-sidekick-build.md` (#7187, PR #7210) and `docs/tasks/web-sidekick-jobs.md`
  (#7192, PR #7212) per `AGENTS.md` parallel staging rules. Kept draft until `#7187` and `#7192`
  land on `main`, at which point this mirror swaps to `@arcward/core` and `../jobs`.
- `apps/web/src/sidekick/stream/index.ts` — Barrel exporting the stream module API.
- `apps/web/src/sidekick/stream/stream.test.ts` — 11 Node unit tests covering contract mirror
  guards, `enabled: false` fail-closed gating (URL flag registration is owned by #7205), 1- and
  2-byte UTF-8/CRLF chunk splits, oversize-line DoS protection, pre-EOF incremental apply,
  skip-and-count resilience, all-skipped failure, mid-stream and pre-aborted `AbortSignal`
  cancellation on both `ReadableStream` and `AsyncIterable`, custom validators, fatal apply
  stops, stream transport resets, and exact metric timing/counters.

## Verification

- Focused unit tests: `pnpm --filter @arcward/web exec vitest run --project node src/sidekick/stream/stream.test.ts` — 11/11 passed (113 ms).
- Typecheck: `pnpm --filter @arcward/web typecheck` — passed.
- Lint: `pnpm --filter @arcward/web exec biome check src/sidekick/stream` — passed (5 files).
- Full `pnpm check` run recorded on the final commit in the PR comments.

## 2026-12-21: mirror removed

Merged `main` (contract #7187 via #7347) and #7212. Deleted `stream/contract-mirror.ts`:
blueprint limits, `BuildJob`, `BuildStep`, `isBlueprint` and `isBuildStep` now come from
`@arcward/core`. `BuildJobUpdate` and the structural `SidekickJobCardSink` (the shape of
`mountSidekickJobs().update`) live in `apply.ts`. The part-kind type test now checks core's
20-kind catalogue instead of the mirror's five.

2026-12-21, after independent review:
- Stop landing while a step is applied no longer loses that step's parts: they are counted
  before the loop exits, so the stopped card shows them and offers Undo (new test).
- `enabled` now fails closed: anything but `true` applies nothing and cancels the incoming
  stream (ReadableStream `cancel()` if unlocked, iterator `return()` otherwise). Tests pass
  `enabled: true` explicitly.
- `StreamApplyResult.skipped` keeps at most 64 entries; `skippedSteps` still counts all.

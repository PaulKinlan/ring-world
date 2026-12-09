# Session Log — 2026-12-09 — Fix Flaky `start-view.test.ts:211` `setInterval(0)` Race (`#1800`)

**Tool / Model:** `antigravity` (`gemini-flash-next`)
**Branch:** `antigravity/fix-1800-start-view-flake`
**Issues:** Closes #1800

## Root Cause

`apps/web/src/integration/start-view-search.ts` (`findStartPlaceOnMain`) slices main-thread search work against `SLICE_MS = 4` and yields to the event loop via `MessageChannel` (`yieldToPage()`). The Node test in `apps/web/src/integration/start-view.test.ts` previously polled `setInterval(() => ticks++, 0)` (`>= 1 ms` libuv timer minimum in Node) against real wall-clock execution of `findStartPlace(..., { worker: false })`, producing `ticks === 0` (`expected 0 to be greater than 0`) whenever `MessageChannel` yields completed faster than the `1 ms` timer floor or warm CPU execution finished under `4 ms`.

## Summary of Fix

- Replaced the nondeterministic `setInterval(0)` / real wall-clock race in `apps/web/src/integration/start-view.test.ts` (`yields to the page during the main-thread sliced fallback`) with:
  - A monotonic virtual clock mock (`vi.spyOn(globalThis.performance, 'now')` advancing `+0.5 ms` per query, cleanly restored in `finally`) so `SLICE_MS = 4` slice boundaries trigger deterministically on any CPU speed without raw `performance.now` calls in test code.
  - A deterministic `SpyMessageChannel` wrapper verifying `yieldToPage()` constructs `MessageChannel` yields (`yieldCalls > 0`) and scheduling a `MessageChannel` probe task strictly on the first yield (`interleavedAfterYield === 1`), proving external page tasks execute before `findStartPlace` resumes.

## Verification (off-GPU / Node + Vite build)

- `pnpm biome check --write apps/web/src/integration/start-view.test.ts`: `Checked 1 file in 45ms`, `0` errors.
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `for i in $(seq 1 20); do pnpm --filter @arcward/web exec vitest run --project node src/integration/start-view.test.ts -t "yields to the page"; done`: **`20/20 PASSED`** (`0/20` flakes).
- `pnpm --filter @arcward/web exec vitest run --project node`: `start-view.test.ts` **`24/24 PASS`** (`5207 ms`) under full 98-file load (`97/98` files passed; unrelated pre-existing `src/flags/audio-stings.test.ts` timed out/raced under load at `:146` & `:226` while passing `2/2` in isolation — filed unassigned `found` issue).
- `pnpm --filter @arcward/web build`: PASS (`742 modules transformed`, `✓ built in 1.02s`).

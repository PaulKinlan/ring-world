# 2026-12-09: Deterministic `MessagePort` sync in `apps/web/src/building/render-bridge.test.ts` (`#3549`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-3549-render-bridge-test-flake` (branched from `origin/main` at `eb53a8d81`)
- **Closes:** `#3549`

## Root Cause

In `apps/web/src/building/render-bridge.test.ts`, the test `'transfers compact SoA shelter slices over MessagePort, replays onPasses, and clears on empty/ring swap'` relied on two fixed `setTimeout(r, 5)` sleeps (originally `20 ms`, reduced to `5 ms` in `#2343`) after `sender.send(...)` calls:

1. Before `hooks.onPasses?.([mockPass], specA)`, if `channel.port2` had not yet dispatched the `setBatch` `MessageEvent` under CPU contention, `replayActive()` observed `latestState === null` and called `setReducedMotion(false)`, failing `expect(reducedStates.at(-1)).toBe(true)` (`AssertionError: expected false to be true`).
2. Before asserting that a mismatched `rkB` batch was ignored (`expect(received.at(-1)?.ringKey).toBe(rkA)`), a fixed sleep raced with actual `MessagePort` event delivery.

## Fix

Test-only fix in `apps/web/src/building/render-bridge.test.ts` (zero changes to `apps/web/src/building/render-bridge.ts`):

- Extracted `sendAndWaitPortMessage(port: MessagePort, emit: () => void)`, which registers a `{ once: true }` `'message'` listener on `channel.port2` (queued strictly after `attachBuildingRenderBridge`'s `'message'` listener), triggers `emit()`, awaits deterministic event delivery via `vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 })`, and cleans up the listener in `finally`.
- Replaced both `await new Promise((r) => setTimeout(r, 5))` waits with `await sendAndWaitPortMessage(channel.port2, ...)` (`0` arbitrary `setTimeout` calls remain).

## Verification (Post-Final-Code-Edit)

- `biome check --vcs-enabled=false apps/web/src/building/render-bridge.test.ts`: `Checked 1 file in 74ms`, `0` issues.
- `tsc -p apps/web/tsconfig.json --noEmit`: exit `0`.
- `pnpm --filter @arcward/web exec vitest run --project node src/building/render-bridge.test.ts --repeats 25` (`26` executions of all `3` tests): `Test Files 1 passed (1)`, `Tests 3 passed (3)`, `5.75s` (`send(64 parts)` Rule-9 `measureBudget` observed `0.0012–0.0081 ms`).
- Full `@arcward/web` node test suite (`vitest run --project node`): `Test Files 206 passed (206)`, `Tests 1093 passed (1093)` (`0` skipped, `32.72s`).
- `node tools/check/src/cli.ts`: all `17` repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `built in 1.42s`.

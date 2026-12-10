# 2026-12-09: Eliminate fixed `setTimeout` `MessagePort` sleeps across 6 additional `apps/web` tests

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-web-async-test-flakes-2` (branched from `origin/main` at `48d48396b`)

## Summary

Replaced fixed `setTimeout(..., 15)` sleeps waiting for asynchronous `MessageChannel` / `MessagePort` deliveries in `6` disjoint `apps/web` unit test files (`0` open PR overlaps, `0` overlap with `2fbc8718` or `1754f046`, `0` edits to `vi.useFakeTimers()` blocks or production files) with deterministic `'message'` listeners and bounded `vi.waitFor(..., { interval: 1, timeout: 5_000 })` synchronization:

1. `apps/web/src/lore-decoder/render-bridge.test.ts` — replaced `flushPort()` (`setTimeout(r, 15)` across `5` calls) with local `sendAndWaitPortMessage(ch.port2, ...)`.
2. `apps/web/src/underground-caves/render-bridge.test.ts` — replaced `flushMessages()` (`setTimeout(r, 15)`) with local `sendAndWaitPortMessages(port, expectedCount, ...)` across `4` active delivery sequences (`1`, `2`, `1`, `1` messages + `4` messages across malformed + valid sends on `ch2.port2`), and deterministic microtask settling after synchronous `sender.close()` drop assertions.
3. `apps/web/src/weather-terminator/render-bridge.test.ts` — replaced `flushPort()` (`setTimeout(r, 15)` across `6` calls on `ch1.port2` and replacement `ch2.port2`) with local `sendAndWaitPortMessages(...)`.
4. `apps/web/src/weather/render-bridge.test.ts` — replaced `flushPort()` (`setTimeout(r, 15)` across `7` real `MessagePort` waits) with local `sendAndWaitPortMessages(...)`, leaving the `vi.useFakeTimers()` lightning-flash decay test untouched.
5. `apps/web/src/world-markings/render-bridge.test.ts` — replaced `flushPort()` (`setTimeout(r, 15)` across `7` calls) with local `sendAndWaitPortMessage(...)`.
6. `apps/web/src/weather-coupled/weather-coupled.test.ts` — replaced fixed `setTimeout(r, 15)` wait after `sender.send(...)` with a `{ once: true }` `'message'` listener on `ch.port2` + `vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 })`.

## Verification (Post-Final-Code-Edit)

- `setTimeout` grep across all `6` touched files: `0` remaining `setTimeout` calls.
- `biome check --vcs-enabled=false` on all `6` `.test.ts` files: `Checked 6 files in 81ms. No fixes applied.`
- `tsc -p apps/web/tsconfig.json --noEmit`: exit `0`.
- `vitest run --project node --repeats 25` across all `6` files (`26` executions per test): `Test Files 6 passed (6)`, `Tests 23 passed (23)`, `Duration 3.03s`.
- Full `@arcward/web` node suite (`vitest run --project node`): `Test Files 206 passed (206)`, `Tests 1097 passed (1097)` (`0` skipped, `Duration 35.87s`).
- `node tools/check/src/cli.ts`: all `17` repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `built in 1.41s`.

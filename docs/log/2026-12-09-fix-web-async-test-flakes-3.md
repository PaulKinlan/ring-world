# 2026-12-09: Eliminate fixed `setTimeout` `MessagePort` sleeps across 6 additional `apps/web` tests (batch 3)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-web-async-test-flakes-3` (branched from `origin/main` at `d8cd9d026`)

## Summary

Replaced arbitrary fixed `setTimeout(..., 10..40)` sleeps waiting on asynchronous `MessageChannel` / `MessagePort` deliveries in `6` additional disjoint `apps/web` unit test files (`0` open PR overlaps, `0` overlap with `2fbc8718`, `1754f046`, or `b3741606`, and `0` changes to production code) with deterministic `'message'` listeners and bounded `vi.waitFor(..., { interval: 1, timeout: 5_000 })` assertions:

1. `apps/web/src/avatars/avatars.test.ts` — replaced the fixed `setTimeout(..., 40)` promise wrapper with an async test counting `>= 4` `'message'` deliveries on `channel.port2` (`send(keyB)`, `send(keyA)`, `setHideAgents(true)`, `clear(keyA)`) via `vi.waitFor` and cleaning up listener + ports in `finally`.
2. `apps/web/src/chord-arc/chord-arc.test.ts` — replaced the fixed `setTimeout(..., 40)` promise wrapper with an async test counting `>= 4` `'message'` deliveries on `channel.port2` (`send(keyB)`, `send(keyA)`, `setActive(false)`, `clear(keyA)`) via `vi.waitFor` and `finally` cleanup.
3. `apps/web/src/craft-boost-gates/session.test.ts` — replaced `waitPortTick()` (`setTimeout(r, 25)` across `3` awaits) with local `waitPortMessage(emit)` (`{ once: true }` `'message'` listener on `ch.port2` + `vi.waitFor`).
4. `apps/web/src/caves-lighting/boot.test.ts` — replaced `setTimeout(r, 20)` waits on `channel.port2` and `ch.port2` with local `sendAndWaitPortMessage(port, emit)`.
5. `apps/web/src/fauna/boot.test.ts` — replaced `setTimeout(r, 20..25)` waits after `stepNow()` / `stop()` with `vi.waitFor` over `batches`, and replaced the duplicate-`bindPort` clear wait on `ch.port2` with a `{ once: true }` `'message'` listener + `vi.waitFor`.
6. `apps/web/src/system-space/boot.test.ts` — replaced both `setTimeout(r, 10)` waits after `sender.send(...)` and `sender.clear(...)` with a local `sendAndWait` listener on `channel.port2` + `vi.waitFor` and `channel.port2.close()` cleanup in `finally`.

## Verification (Post-Final-Code-Edit)

- `setTimeout` grep across all `6` touched files: `0` remaining `setTimeout` calls.
- `biome check --vcs-enabled=false` on the `6` `.test.ts` files: `Checked 6 files in 38ms. No fixes applied.`
- `tsc -p apps/web/tsconfig.json --noEmit`: exit `0`.
- `vitest run --project node --repeats 25` across all `6` files (`26` executions per test): `Test Files 6 passed (6)`, `Tests 27 passed (27)`, `Duration 49.24s`.
- Full `@arcward/web` node suite (`vitest run --project node`): `Test Files 206 passed (206)`, `Tests 1098 passed (1098)` (`0` skipped, `Duration 11.78s`).
- `node tools/check/src/cli.ts`: all `17` repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `built in 1.23s`.

# 2026-12-09: Replace fixed `setTimeout` `MessagePort` waits across 5 `apps/web` bridge test files

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-web-messageport-test-flakes` (branched from `origin/main` at `57ef24691`)

## Summary

Replaced arbitrary fixed `setTimeout(...)` sleeps around `MessageChannel` / `MessagePort` deliveries in `5` sibling bridge unit test files (`0` open PR overlaps, `0` edits to `apps/web/src/building/render-bridge.test.ts` or any production source files) with deterministic `'message'` event listeners and bounded `vi.waitFor(..., { interval: 1, timeout: 5_000 })` assertions:

1. `apps/web/src/digging/render-bridge.test.ts` — replaced `6` fixed `setTimeout(r, 15..30)` waits (`1` batch of `2` posted messages + `5` single-message posts) with local `sendAndWaitPortMessages(channel.port2, expectedCount, ...)`.
2. `apps/web/src/cairns/render-bridge.test.ts` — replaced `flushPort()` (`setTimeout(r, 15)` across `7` call sites, preserving the `vi.spyOn(ch.port2, 'addEventListener')` expectation) with local `sendAndWaitPortMessage(ch.port2, ...)`.
3. `apps/web/src/echo-stones/render-bridge.test.ts` — replaced `flushMicrotasks()` (`setTimeout(resolve, 15)` across `7` call sites, handling `1`- and `2`-message post sequences including `attachEchoStonesRenderRelay` init and OS/a11y reduced-motion transitions) with local `sendAndWaitPortMessages(channel.port2, expectedCount, ...)`.
4. `apps/web/src/ecology/migration-bridge.test.ts` — replaced fixed `setTimeout(r, 25)` wait with `vi.waitFor(() => expect(portPayloads.length).toBeGreaterThanOrEqual(2), { interval: 1, timeout: 5_000 })` waiting on both `sampleNow()` deliveries already collected on `channel.port2`.
5. `apps/web/src/ecology/render-bridge.test.ts` — replaced fixed `setTimeout(r, 5)` wait after sending to `brokenPass` with a `{ once: true }` `'message'` listener on `channel.port2` + `vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 })`.

## Verification (Post-Final-Code-Edit)

- `setTimeout` grep across all `5` touched files: `0` remaining `setTimeout` calls.
- `biome check --vcs-enabled=false` on the `5` `.test.ts` files: `Checked 5 files in 98ms. No fixes applied.`
- `tsc -p apps/web/tsconfig.json --noEmit`: exit `0`.
- `vitest run --project node --repeats 25` across all `5` files (`26` executions per test): `Test Files 5 passed (5)`, `Tests 20 passed (20)`, `Duration 58.30s`.
- Full `@arcward/web` node test suite (`vitest run --project node`): `Test Files 206 passed (206)`, `Tests 1094 passed (1094)` (`0` skipped, `Duration 27.79s`).
- `node tools/check/src/cli.ts`: all `17` repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `built in 1.24s`.

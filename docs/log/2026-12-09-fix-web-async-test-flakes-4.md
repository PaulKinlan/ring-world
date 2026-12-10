# 2026-12-09: Eliminate fixed `setTimeout` `MessagePort` sleeps across 6 additional `apps/web` tests (batch 4)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-web-async-test-flakes-4` (branched from `origin/main` at `eed6cc992`)

## Summary

Replaced arbitrary fixed `setTimeout(..., 15..25)` sleeps waiting on asynchronous `MessageChannel` / `MessagePort` deliveries in `6` more disjoint `apps/web` unit test files (`0` open PR overlaps, `0` overlap with `2fbc8718`, `1754f046`, `b3741606`, or `db46f168`, and `0` changes to production code) with deterministic `'message'` listeners and bounded `vi.waitFor(..., { interval: 1, timeout: 5_000 })` assertions:

1. `apps/web/src/ecology/boot.test.ts` — replaced all `4` fixed `setTimeout(r, 25)` waits after initial `attachEcologyHud`, reduced-motion change, ring swap, and `ctrl.stop()` with `vi.waitFor` over `received` on `channel.port2`.
2. `apps/web/src/sky-trails/trails.test.ts` — replaced both `setTimeout(r, 20)` waits after `channel.port1.postMessage(...)` (ignored wrong `ringKey` and active `ringKey`) with local `sendAndWait(emit)` (`{ once: true }` `'message'` listener on `channel.port2` + `vi.waitFor`).
3. `apps/web/src/meteor-shower/meteors.test.ts` — replaced both `setTimeout(r, 20)` waits after `channel.port1.postMessage(...)` with local `sendAndWait(emit)` on `channel.port2`.
4. `apps/web/src/weather-terminator/boot.test.ts` — replaced `flush()` (`setTimeout(r, 15)` across `6` awaits in the live `MessageChannel` test) with `channel.port2` delivery tracking (`portDeliveries` + `vi.waitFor`) on active sends/ring-swap/stop and deterministic microtask settling on redundant `0`/`NaN` repair no-ops; left the separate `vi.useFakeTimers()` test untouched.
5. `apps/web/src/weather/boot.test.ts` — replaced `flush()` (`setTimeout(r, 15)` across `6` awaits after `attachWeatherHud`, `sampleNow()`, ring swap, and `ctrl.stop()`) with `runAndWaitPort` tracking `'message'` deliveries on `channel.port2` + `vi.waitFor`.
6. `apps/web/src/lore-decoder/boot.test.ts` — replaced all `5` fixed `setTimeout(r, 25)` waits after `attachLoreDecoder`, `studyInscription()`, reduced-motion media change, ring swap, and `ctrl.stop()` with `portDeliveries` tracking on `channel.port2` + `vi.waitFor` and `channel.port2.close()` cleanup in `finally`.

## Verification (Post-Final-Code-Edit)

- `setTimeout` grep across all `6` touched files: `0` remaining `setTimeout` calls.
- `biome check --vcs-enabled=false` on the `6` `.test.ts` files: `Checked 6 files in 59ms. No fixes applied.`
- `tsc -p apps/web/tsconfig.json --noEmit`: exit `0`.
- `vitest run --project node --repeats 25` across all `6` files (`26` executions per test): `Test Files 6 passed (6)`, `Tests 29 passed (29)`, `Duration 13.06s`.
- Full `@arcward/web` node suite (`vitest run --project node`): `Test Files 206 passed (206)`, `Tests 1099 passed (1099)` (`0` skipped, `Duration 13.77s`).
- `node tools/check/src/cli.ts`: all `17` repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- `pnpm --filter @arcward/web run build`: `built in 1.28s`.

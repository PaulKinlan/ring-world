# 2026-12-09 — Migrate remaining `@arcward/sim` tests onto `@arcward/perfkit` (`#1039`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
- **Branch:** `antigravity/test-1039-sim-perfkit`
- **Issue:** `Refs #1039` (also unblocks `#1114` `performance.now()` repo check for `packages/sim`)

## What was done

Migrated the last three test files in `packages/sim` that still called raw `performance.now()`:

1. `packages/sim/src/echo-stones/echo-stones.test.ts`:
   - Replaced manual `performance.now()` loops for `idle` (`0.005 ms` real budget, `10×` CI guard) and `active(24)` (`0.05 ms` real budget, `10×` CI guard) `stepEchoStones` checks with `measureBudget(..., { rounds: 3 })` from `@arcward/perfkit`.
   - Measured locally (`factor 1.00`): `idle = 0.015 us/tick` (budget `5 us`), `active(24) = 0.018 us/tick` (budget `50 us`).
2. `packages/sim/src/water/capture.test.ts`:
   - Migrated the `WATER_CAPTURE_DIR`-gated `dryTick` benchmark from manual `performance.now()` to `measureBudget(..., { rounds: 3 })` and replaced the per-tick capture trace timer with Node's `process.hrtime.bigint()`.
3. `packages/sim/src/core/worker.browser.test.ts`:
   - Replaced wall-clock rate/epoch assertions (`performance.now()` / `performance.timeOrigin + performance.now()`) with `Date.now()`.

## Verification

- `git grep -n 'performance\.now' -- 'packages/sim/**/*.test.ts'` -> `0` matches.
- `node tools/check/src/cli.ts` -> PASS (`layers, imports, determinism, task files, wgsl`).
- `@arcward/sim` `typecheck` -> PASS.
- `@arcward/sim` `lint` (`biome check .`, `107` files) -> PASS.
- `@arcward/sim` Node `src/echo-stones/echo-stones.test.ts` -> `1/1` file (`8/8` tests) PASS.
- `@arcward/sim` Chromium `src/core/worker.browser.test.ts` -> `1/1` file (`3/3` tests) PASS.

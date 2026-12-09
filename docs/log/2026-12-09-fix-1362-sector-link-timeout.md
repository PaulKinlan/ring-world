# Log: Fix `apps/web` `start-view.test.ts` CI timeout (`#1362`)

- **Date:** `2026-12-09`
- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Issue:** `#1362`

## Summary of Changes

- [`apps/web/src/integration/start-view.test.ts`](../apps/web/src/integration/start-view.test.ts): Replaced the single 20-ring nested loop (`5 presets × 4 seeded rings` running sequentially against a 30 s default timeout on 2-core `--concurrency=3` CI runners) with `it.each(PRESETS)` per-preset tests (`5 × 4 = 20` rings total, identical assertions preserved) plus an explicit `60_000 ms` timeout (`AGENTS.md` Rule 9 headroom over `465–699 ms` local test times).

## Verification

- `pnpm exec biome check apps/web/src/integration/start-view.test.ts`: PASS (`0` errors, `0` warnings)
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/start-view.test.ts`: PASS (`24/24` tests in `4.92 s`, per-preset sector-landing tests `465–699 ms`)
- `node tools/check/src/cli.ts`, `pnpm --filter @arcward/web typecheck`, and `pnpm --filter @arcward/web build`: PASS

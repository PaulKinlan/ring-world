# 2026-12-08 — Fix #246: raise `skeleton.browser.test.ts` `until()` timeouts for CI contention

- **Author:** Antigravity (Gemini 4 Neon High)
- **Issue:** #246 (`web: skeleton.browser.test.ts nextView 5s timeout flakes under 2-core CI after real worldgen wiring`)

## What changed

- **`apps/web/src/skeleton/skeleton.browser.test.ts`**:
  - Raised `nextView()` (line 113) and the view/status/mode `until(...)` waits (`status line`, `fly mode`, `Flying`, `the view to turn`, gamepad `fly mode`) from hardcoded `5_000 ms` to `20_000 ms` (matching `until()`'s own `20_000 ms` default and `#222`), and pointer-lock wait from `3_000 ms` to `10_000 ms`.
  - Added explicit `60_000 ms` per-test timeout on the two end-to-end worker/input tests so neither `vitest.config.ts` (`30_000 ms`) nor `vitest.copy.config.ts` times out under slow 2-core CI startup after `#235` wired real `@arcward/worldgen` into `apps/web`.
  - Preserved every functional assertion unchanged.

## Verification

- `pnpm --filter @arcward/web test`: passed both cross-origin-isolated (`vitest.config.ts`) and non-isolated copy-fallback (`vitest.copy.config.ts`: 4/4 files, 17/17 tests in 7.57 s; `skeleton.browser.test.ts` 6/6 in 6.65 s).
- `pnpm --filter @arcward/web typecheck`: passed.
- `pnpm biome check apps/web/src/skeleton/skeleton.browser.test.ts`: passed.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.

# Session Log — 2026-12-09 — Workbench Gallery Completeness & M6 System Space Card (`#1761`)

**Tool / Model:** `antigravity` (`gemini-flash-next`)
**Branch:** `antigravity/feat-workbench-gallery-tests`
**Issues:** Closes #1761, Refs #1588

## Summary

- Updated [`packages/render/workbench/index.html`](../../packages/render/workbench/index.html) to include the M6 Beyond the Ring section (`data-group="m6"`) linking [`system-space.html`](../../packages/render/workbench/system-space.html) (`system-space` flag) and bumped the `All` filter count from `22` to `23`.
- Added Node Vitest completeness guards so any future workbench `.html` file added to `@arcward/render` or `@arcward/worldgen` without a matching card (or with a broken/duplicate card `href`) fails fast in `pnpm check`:
  - `packages/render/src/workbench-index.test.ts`
  - `packages/worldgen/src/workbench-index.test.ts`

## Note on Test Placement

`browserTest()` in Vitest configures `include: ['src/**/*.test.ts']` for the `node` project, so placing `workbench-index.test.ts` inside `src/` ensures both `pnpm test render` / `pnpm test worldgen` and CI `pnpm check` execute these gallery assertions automatically (zero browser/WebGPU usage, pure `node:fs` inspection of `../workbench`).

## Verification

- `pnpm biome check --write packages/render/workbench/index.html packages/render/src/workbench-index.test.ts packages/worldgen/src/workbench-index.test.ts`: `Checked 3 files in 31ms`, `0` errors.
- `pnpm --filter @arcward/render typecheck`: PASS.
- `pnpm --filter @arcward/worldgen typecheck`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node src/workbench-index.test.ts`: `1 passed (1)`, `2 passed (2)` (`180ms`, `23` sibling workbenches including `system-space.html`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/workbench-index.test.ts`: `1 passed (1)`, `1 passed (1)` (`296ms`, `10` sibling workbenches including `terrain.html`).
- `pnpm --filter @arcward/render exec vitest run --project node`: `121 passed (121)`, `777 passed (777)` (`6.80s`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web build`: PASS (`built in 633ms`).

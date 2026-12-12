# Session Log: Fix Concurrent `dev/serve.test.ts` Inspector Port & State Contention (`Closes #5200`)

- **Date:** 2026-12-11
- **Author / Tool:** `[antigravity]` (Antigravity `render-trees`)
- **Branch:** `antigravity/fix-5200-vite-cloudflare-inspector-port`
- **Issue:** `Closes #5200`

## Root Cause

`apps/web/vite.config.ts` enabled `cloudflare({ configPath: COLLECTOR_CONFIG, persistState: { path: COLLECTOR_STATE }, ... })` unconditionally during `command === 'serve'`, causing two races whenever `dev/serve.test.ts` ran concurrently across worktrees or alongside another Vite/Miniflare process:
1. `@cloudflare/vite-plugin` defaults `inspectorPort` to probing `getFirstAvailablePort(9229)` asynchronously before Miniflare binds `127.0.0.1:9229`, creating a TOCTOU race that fails with `Error: listen EADDRINUSE: address already in use 127.0.0.1:9229`.
2. Reusing `persistState: { path: COLLECTOR_STATE }` inside Vitest caused concurrent processes in the same checkout to fail with `SQLITE_BUSY: database is locked` when starting `workerd`.

## What Changed

- **`apps/web/vite.config.ts`:**
  - Exported `cloudflareDevOptions(isVitest = Boolean(process.env.VITEST))` and spread it into `cloudflare({ ... })`.
  - Under Vitest (`isVitest === true`), sets `persistState: false` (ephemeral in-memory Worker state) and `inspectorPort: false` (skips binding port `9229` and avoids the `getFirstAvailablePort` TOCTOU race).
  - Preserves `{ persistState: { path: COLLECTOR_STATE } }` with default inspector behavior for normal `pnpm dev`.
- **`apps/web/dev/serve.test.ts`:**
  - Added unit test verifying `cloudflareDevOptions(true)` returns `{ persistState: false, inspectorPort: false }` while `cloudflareDevOptions(false)` preserves `{ persistState: { path: COLLECTOR_STATE } }` with no `inspectorPort` override.

## Verification

- Biome (`biome check --write apps/web/vite.config.ts apps/web/dev/serve.test.ts`): **PASS (`0` issues)**.
- TypeScript (`tsc --noEmit -p tsconfig.json` + `tsconfig.node.json`): **PASS (`0` errors)**.
- Concurrent `dev/serve.test.ts` stress test (two simultaneous `vitest run --project node dev/serve.test.ts` subprocesses in the same worktree): **both `6/6` PASS (`2,631 ms` and `2,641 ms`, `0` `EADDRINUSE` / `0` `SQLITE_BUSY`)**, plus `--repeats 3` **`6/6` PASS (`1,669 ms` test execution, `2.59 s` total)**.
- Full off-GPU check (`pnpm check --strict --browser=none`) run on final clean commit SHA prior to opening Draft PR.

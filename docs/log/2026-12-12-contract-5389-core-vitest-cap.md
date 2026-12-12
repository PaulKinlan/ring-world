# 2026-12-12 — Contract #5389 Slice 4: Bound `@arcward/core` Vitest Node Worker Pool

**Issue:** #5389 (Slice 4, `contract`)  
**Branch:** `antigravity/contract-5389-core-vitest-cap` (`Refs #5389`)  
**Scope:**
- `packages/core/vitest.config.ts`
- `docs/log/2026-12-12-contract-5389-core-vitest-cap.md`

## Problem

`@arcward/core` (Layer 0, zero workspace dependencies) had no `vitest.config.ts`, so running its 22 test files defaulted to Vitest's uncapped `cores - 1` Node forks per run, contributing to multi-worktree CPU/RAM/swap oversubscription and process-spawn churn during parallel checks.

## Changes

- **`packages/core/vitest.config.ts`**:
  - Added a self-contained Layer-0 Vitest config (`node:os` + `vitest/config`, zero workspace imports and zero `package.json` / `pnpm-lock.yaml` changes).
  - Bounded `maxWorkers` via `ARCWARD_NODE_WORKERS` (default `3` locally, `2` when `CI` is active, clamped to `[1, availableParallelism()]`), retained `pool: 'forks'`, and enabled `isolate: false` after verifying all 22 `@arcward/core` test files pass cleanly in non-isolated mode.

## Verification

- Verified `biome check`, `tsc --noEmit -p tsconfig.json`, `@arcward/core` Vitest suite (`22` test files, both default workers and `ARCWARD_NODE_WORKERS=1`), and full uncached `TURBO_FORCE=true pnpm check --strict` (recorded on PR).

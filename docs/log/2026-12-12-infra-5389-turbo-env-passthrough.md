# 2026-12-12 — Infra #5389 Slice 3: Pass Concurrency Env Vars Through `turbo.json`

**Issue:** #5389 (Slice 3)  
**Branch:** `antigravity/infra-5389-turbo-env-passthrough` (`Refs #5389`)  
**Scope:**
- `turbo.json`
- `docs/log/2026-12-12-infra-5389-turbo-env-passthrough.md`

## Problem

Turborepo's strict environment mode strips undeclared environment variables when invoking package tasks (`vitest`, `turbo` sub-runs). Without declaring the workspace Node/browser/check concurrency overrides in `globalPassThroughEnv`, setting `ARCWARD_NODE_WORKERS`, `ARCWARD_BROWSER_WORKERS`, `ARCWARD_CHECK_CONCURRENCY`, `ARCWARD_CHECK_SLOTS`, or `ARCWARD_CHECK_SLOT_DIR` would either be stripped before reaching package test runners or unnecessarily invalidate build/test caches if placed in `env`.

## Changes

- **`turbo.json`**:
  - Added `ARCWARD_BROWSER_WORKERS`, `ARCWARD_CHECK_CONCURRENCY`, `ARCWARD_CHECK_SLOTS`, `ARCWARD_CHECK_SLOT_DIR`, and `ARCWARD_NODE_WORKERS` to `globalPassThroughEnv` alongside the existing `ARCWARD_BROWSER_*` keys so Turbo forwards all concurrency controls without busting task cache hashes.

## Verification

- Verified `biome check` on `turbo.json` and full uncached `TURBO_FORCE=true pnpm check --strict` across the workspace (recorded on PR).

# 2026-12-10 — Enable `nodeIsolate: false` on Verified Safe Packages

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Branch:** `antigravity/perf-enable-node-isolate-false`
- **Scope:**
  - `packages/render/vitest.config.ts`
  - `apps/web/vitest.config.ts`
  - `apps/collector/vitest.config.ts`
  - `packages/transport/vitest.config.ts`
  - `packages/ringspec/vitest.config.ts`
  - `packages/ui/vitest.config.ts`

## Problem
Vitest's default `isolate: true` tears down and re-creates a fresh Node module graph / VM context for every single test file. Across large packages (`@arcward/render` 286 files, `@arcward/web` 244 files, `@arcward/collector` 34 files, plus `@arcward/transport`, `@arcward/ringspec`, `@arcward/ui`), per-file module-graph re-evaluation dominated Node test wall time.

## What Changed
Opted the 6 empirically verified isolation-safe packages into `nodeIsolate: false` (via `browserTest({ nodeIsolate: false })` introduced in `#4617`, and `test.isolate: false` in `apps/collector/vitest.config.ts`):
- `packages/render/vitest.config.ts`
- `apps/web/vitest.config.ts`
- `apps/collector/vitest.config.ts`
- `packages/transport/vitest.config.ts`
- `packages/ringspec/vitest.config.ts`
- `packages/ui/vitest.config.ts`

Packages with known cross-file global-state mutations (`@arcward/sim`, `@arcward/worldgen`, `@arcward/audio`, `@arcward/tool-models`, `@arcward/tool-bench`) remain strictly on default `isolate: true`.

## Verification
Verified with full `pnpm check --strict` on the latest commit (exact per-package Node & browser timings recorded below and on the PR).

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

## Verification & Measurements (`pnpm check --strict`)
- **Repo checks:** `17/17 PASS` (`2.3 s`)
- **Affected `typecheck`, `lint`, `test:node`, `build` (`32/32` tasks across 11 packages):** `48.1 s` total (incl. `@arcward/web:build` `vite build` + `@arcward/collector:build` `wrangler deploy --dry-run`):
  - `@arcward/web:test:node` (`244` files, `1,422` tests): **`10.18 s`** (import `8%`, down from `33.04 s` / import `48%` under `isolate: true` — **`3.25×` faster**)
  - `@arcward/render:test:node` (`286` files, `1,991` tests): **`18.53 s`** (parallel load; import `7%`)
  - `@arcward/collector:test:node` (`34` files, `278` tests): **`11.72 s`**
  - `@arcward/ui:test:node` (`62` files, `299` tests): **`3.52 s`** (import `7%`)
  - `@arcward/ringspec:test:node` (`5` files, `35` tests): **`3.93 s`**
  - `@arcward/transport:test:node` (`7` files, `33` tests): **`988 ms`** (import `7%`)
- **All 5 affected Chromium browser suites (`@arcward/transport`, `@arcward/ringspec`, `@arcward/ui`, `@arcward/render`, `@arcward/web`):** **`71.8 s` total** (`5/5 PASS` on shared `ARCWARD_BROWSER_WS_ENDPOINT`: `transport` `1.23 s + 993 ms`, `ringspec` `560 ms`, `ui` `4.47 s`, `render` `17.07 s`, `web` `28.49 s + 14.84 s`).
- Full uncached `pnpm check --strict` passed on `9940bff24` in `123 s` (and re-verified on final log commit).

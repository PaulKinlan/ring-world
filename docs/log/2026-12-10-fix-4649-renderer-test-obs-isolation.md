# 2026-12-10 — Isolate `@arcward/obs` recorder state in `renderer.test.ts` (`Closes #4649`)

- **Tool / Model:** `antigravity` (`hydrogen-l-tf-high`, swarm role `player-controller`)
- **Branch:** `antigravity/fix-4649-renderer-test-obs-isolation`
- **Issue:** `#4649` (`found` during `PR #4643` verification)

## What changed

Strictly scoped to [`packages/render/src/frame/renderer.test.ts`](../../packages/render/src/frame/renderer.test.ts) (zero edits to `packages/render/src/frame/renderer.ts`, `packages/core/`, or `pnpm-lock.yaml`):

1. Added `stopObs()` at the start of `beforeEach` and `afterEach` in both `describe` suites (`Renderer.resize and #setup() OOM rollback (#926)` and `Renderer lifecycle, captureOneShot, GpuTimer abort, and resolveInternalSize guards (#1768)`) so `@arcward/obs` `pending` records and active state never leak into or out of tests under `@arcward/render`'s `nodeIsolate: false` Vitest pool.
2. Added explicit `stopObs()` immediately before `initObs(...)` in `emits render.size obs events only when output size, internal size, or quality changes (#4575)` to prevent buffered `obs` records from prior tests from being delivered into `events`.
3. Added `clears prior unflushed obs records via stopObs before isolating render.size telemetry (#4649)` verifying `stopObs()` discards stale `render.size` telemetry from a prior unclosed `initObs()` session.

## Checks

### Off-GPU checks (on `origin/main` `4c4a9c3e5`)

- `biome check --write --vcs-enabled=false packages/render/src/frame/renderer.test.ts`: passed (`Checked 1 file in 44ms. No fixes applied.`)
- `pnpm --filter @arcward/render lint`: passed (`Checked 1134 files in 1021ms`)
- `pnpm --filter @arcward/render typecheck`: passed
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/renderer.test.ts --repeats 25`: passed (`14 passed (14)` tests x 25 repeats in `1.15s`)
- `pnpm --filter @arcward/render test:node --no-cache`: passed (`292 passed (292)` files, `2027 passed (2027)` tests in `11.41s`)
- `pnpm check --browser=none`: passed in `30 s` (`repo checks` `17/17` passed; `7/7` affected tasks passed: `@arcward/render:test:node` `292/292` / `2027/2027`, `@arcward/web:test:node` `248/248` / `1438/1438`, `@arcward/web:build`)

### Full `pnpm check` (under `[gpu-lock]`)

- Pending `[gpu-lock]` turn (`@arcward/render:test:browser` is triggered because a file under `packages/render/` changed).

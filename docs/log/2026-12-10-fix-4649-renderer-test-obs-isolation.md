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

### Full `pnpm check` (under `[gpu-lock]` on `origin/main` `65836512a`)

- Merged latest `origin/main` (`65836512a` at `9f6e51201`) and ran `pnpm install --frozen-lockfile --prefer-offline`.
- `pnpm check` on `9f6e51201`: `pnpm check passed on 9f6e51201 in 95 s` (`repo checks` `17/17` in `9.7 s`; `typecheck, lint, Node tests, and build` `7/7` tasks: `@arcward/render:test:node` `293/293` / `2032/2032`, `@arcward/web:test:node` `250/250` / `1448/1448`, `@arcward/web:build`; `@arcward/render:test:browser` `177 passed | 1 skipped (178)` files, `525 passed | 1 skipped (526)` tests in `50.2 s`, `1` pre-existing skip in `src/models/material/screenshots.browser.test.ts`). *(Note: an initial `pnpm check` run on `9f6e51201` timed out/failed in `@arcward/render:test:browser` after `258.82s` on `atmosphere-hifi/pass.browser.test.ts` module fetch and `worker.browser.test.ts`; both passed standalone in `6.73s` and full `pnpm check` passed in `95 s`.)*
- Cached re-run of `pnpm check` on the final commit (after recording these results) verifies `.git/arcward-check-receipt.json` on the final pushed SHA.

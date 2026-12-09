# Session log — migrate `@arcward/collector` and disjoint `@arcward/render` budget tests onto `measureBudget` (`Refs #1039`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Date:** 2026-12-09
- **Issue:** `Refs #1039` (`test: move the remaining hand-timed checks onto measureBudget (@arcward/perfkit)`)
- **Branch:** `antigravity/test-1039-collector-render-measure-budget`

## What I did

Migrated the remaining hand-timed CPU budget tests in `@arcward/collector` and disjoint `@arcward/render` modules onto `measureBudget` from `@arcward/perfkit` (both packages already depend on `@arcward/perfkit` in `package.json`, so zero lockfile or production-code changes were needed, and every touched file is 100% disjoint from active visual-realism work in `terrain/`, `water/`, `trees/`, `groundcover/`, `micro-life/`, `shadows/`, `atmosphere-hifi/`, `clouds/`, and `post/`):

- `apps/collector/src/sourcemaps/sourcemaps.test.ts` — adversarial ReDoS `parseStackFrame` timing check migrated onto `measureBudget`.
- `packages/render/src/digging/surface-nets.test.ts` — noisy `32^3` chunk `meshDensityChunk` timing check migrated onto `measureBudget`.
- `packages/render/src/digging/pass.browser.test.ts` — 64-chunk warm frame CPU check migrated onto `measureBudget`.
- `packages/render/src/sky-delighters/pass.browser.test.ts` — warm frame CPU encode check migrated onto `measureBudget`.
- `packages/render/src/horizon-skirt/pass.browser.test.ts` — warm `OverviewSkirtPass.encode` CPU check migrated onto `measureBudget`.
- `packages/render/src/atmosphere/pass.browser.test.ts` — 3-pass `AtmospherePass` frame CPU check migrated onto `measureBudget`.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/collector run typecheck && pnpm --filter @arcward/collector run lint`: **PASS** (`51` files, `0` issues)
- `pnpm --filter @arcward/collector exec vitest run src/sourcemaps/sourcemaps.test.ts`: **1/1 file, 15/15 tests PASS** (`0.004 ms`, `runner 1.00`)
- `pnpm --filter @arcward/render run typecheck && pnpm --filter @arcward/render run lint`: **PASS** (`349` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/surface-nets.test.ts`: **1/1 file, 13/13 tests PASS** (`1.573 ms`, `runner 1.00`, budget `2 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts src/digging/pass.browser.test.ts src/horizon-skirt/pass.browser.test.ts src/atmosphere/pass.browser.test.ts`: **4/4 files, 16/16 tests PASS** (`6.07 s`)
  - `horizon-skirt`: `0.060 ms` (`runner 1.00`)
  - `sky-delighters`: `0.225 ms` (`runner 1.00`)
  - `digging`: `0.160 ms` (`runner 1.00`)
  - `atmosphere`: `0.560 ms` (`runner 1.00`, golden `0.00%` pixel diff)

## What is left

- Remaining `#1039` work: the 4 active-PR render budget test files (`atmosphere-hifi/pass`, `shadows/cascades`, `micro-life/pass`, `terrain/cache`) once those PRs land, plus the small `dependencies` PR adding `@arcward/perfkit` to the remaining packages (`address`, `light`, `obs`, `apps/web`, etc.) and any final `tools/check` guard.

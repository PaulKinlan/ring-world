# 2026-12-08: contract-plants (`#80`, Antigravity, `hydrogen-l-tf-xhigh`)

Task: `contract-plants` (`#80`, `docs/tasks/contract-plants.md`), strictly additive `contract` PR for `@arcward/core`.
Branch: `antigravity/contract-plants-80` (branched from `origin/main` `ee79020`, merged `origin/main` `3576213` after `#315`).

## Affected tasks & downstream packages

- Directly unblocks M1.5 tasks: `#82` (`worldgen-tree-shapes`), `#83` (`worldgen-plants`), and `#84` (`render-ground-cover`).
- `#307` (`packages/transport/src/gen-jobs.browser.test.ts` narrowing for `genOverview` before accessing `job.rows`) landed in PR `#315` (`3576213`) and was merged into this branch so `#80` stays strictly inside `packages/core` + `docs/plan/`.

## What changed

- `packages/core/src/plants.ts` (new, re-exported via `packages/core/src/index.ts`):
  - `PLANT_TILE_LEVEL = 2`, `PLANT_INSTANCE_FLOATS = 8`, `PLANT_FIELD`, `TREE_VARIANTS = 4`
  - `PlantTile`, `TreeMesh`, `PlantJob`, `PlantJobResult`
- `packages/core/src/render-pass.ts`:
  - Added `trees: 220` and `groundcover: 240` to `PASS_ORDER` (preserving all existing M1 pass keys and values).
- `packages/core/src/messages.ts`:
  - Extended `GenJob` with `| PlantJob`, `GenResult` with `| PlantJobResult`, and `GenResultOf<J>` with `'genPlants'` and `'genTreeMesh'`.
- `packages/core/src/plants.test.ts` (new) & `packages/core/src/messages.test.ts`:
  - Verified distinct `PLANT_FIELD` offsets `< PLANT_INSTANCE_FLOATS`, strictly increasing `PASS_ORDER`, `GenJob`/`GenResultOf` type mapping, and `isMessage` accepting every `AnyMessage['type']` while rejecting job kinds (`genTile`, `genPlants`, `genTreeMesh`).
- `docs/plan/2026-12-08-implementation-plan.md`:
  - Updated section 5 contract sketch with `plants.ts` and `trees: 220, groundcover: 240`.

## Checks (local, post-`#315` merge `379dbe5`)

- `pnpm test core`: 6/6 test files, 37/37 tests passed (`146 ms`).
- `pnpm exec biome check packages/core/src docs/plan/2026-12-08-implementation-plan.md`: 0 errors.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm check:all`: **75 successful, 75 total** (`51.24s`), all workspace `typecheck`, `lint`, and `test` targets green including `@arcward/transport` and `@arcward/web`.

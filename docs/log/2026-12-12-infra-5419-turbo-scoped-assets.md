# 2026-12-12 — `infra-turbo-scoped-asset-inputs`: Scope `assets/surfaces` and `assets/models` out of Root `turbo.json` (`Closes #5443`, `Refs #5419`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/infra-5419-turbo-scoped-assets` (off `origin/main` `146c7633a`)
- **Issue:** Closes `#5443` (Refs `#5419` Infra Wave 33 Task #3)

## Summary

Stopped binary texture (`assets/surfaces/**`, `106` tracked files) and 3D GLB model (`assets/models/**`, `303` tracked files) changes from invalidating Turborepo caches across all 28 workspace packages:

1. **`turbo.json`:** Removed `"globalDependencies": ["assets/surfaces/**", "assets/models/**"]`.
2. **`apps/web/turbo.json`:** Added `"$TURBO_ROOT$/assets/surfaces/**"` and `"$TURBO_ROOT$/assets/models/**"` to `tasks.test.inputs`, `tasks['test:node'].inputs`, `tasks['test:browser'].inputs`, and `tasks.build.inputs`.
3. **`packages/render/turbo.json`:** Added package-level Turbo configuration extending `"//"` and scoping `"$TURBO_ROOT$/assets/surfaces/**"` + `"$TURBO_ROOT$/assets/models/**"` onto `test`, `test:node`, and `test:browser` inputs.
4. **`tools/check/src/infra.test.ts`:** Updated the root/package `turbo.json` architecture test to assert `assets/surfaces/**` and `assets/models/**` are absent from root `globalDependencies` and present in `apps/web/turbo.json` and `packages/render/turbo.json`.

## Package Asset Input Audit

- `tools/surfaces/turbo.json`: Already declares `"$TURBO_ROOT$/assets/surfaces/**"` on `test` and `test:node`.
- `tools/models/`: Tests use synthetic temporary directories rather than reading `REPO_ROOT/assets/models`.
- `apps/collector/turbo.json`: Does not read `assets/models` or `assets/surfaces` on disk (`build` depends on `@arcward/web#build`).
- `tools/bench/turbo.json`: Reads `assets/models/**` (`src/models.test.ts`, `visual/visual.test.ts`) and `assets/surfaces/**` (`src/server.test.ts`, `gpu-checks/render-surface-materials.ts`) without declaring `$TURBO_ROOT$/assets/...` in `tools/bench/turbo.json` — filed follow-up `#5462` (`found,bug,size-S`) rather than expanding `owns` beyond `#5443`.

## Turborepo `--dry=json` Hash Verification

`pnpm exec turbo run build test:node --dry=json` before vs after the change:

| Scope / Package | Before (`globalDependencies`) | After (`turbo-scoped-asset-inputs`) |
| --- | --- | --- |
| `globalCacheInputs.files` | `409` tracked `assets/models/**` + `assets/surfaces/**` files | **`0` files (`{}`)** |
| `@arcward/core` (`build` / `test:node`) | Hashes all `409` global asset files | `surfaces: 0, models: 0, globs: []` |
| `@arcward/worldgen` (`build` / `test:node`) | Hashes all `409` global asset files | `surfaces: 0, models: 0, globs: []` |
| `@arcward/sim` (`build` / `test:node`) | Hashes all `409` global asset files | `surfaces: 0, models: 0, globs: []` |
| `@arcward/audio` (`build` / `test:node`) | Hashes all `409` global asset files | `surfaces: 0, models: 0, globs: []` |
| `@arcward/collector` (`build` / `test:node`) | Hashes all `409` global asset files | `surfaces: 0, models: 0, globs: []` |
| `@arcward/tool-surfaces` (`test:node`) | `surfaces: 106` + `409` global | `surfaces: 106, models: 0` (`../../assets/surfaces/**`) |
| `@arcward/render` (`test:node`) | `409` global | **`surfaces: 106, models: 303`** (`../../assets/models/**`, `../../assets/surfaces/**`) |
| `@arcward/web` (`build`, `test:node`) | `409` global | **`surfaces: 106, models: 303`** (`../../assets/models/**`, `../../assets/surfaces/**`) |

## Verification

- `pnpm --filter @arcward/tool-check exec vitest run src/infra.test.ts`: `1/1` (`9/9` tests) PASS.
- `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict --browser=none` and full `TURBO_FORCE=true pnpm check --strict` recorded on the PR.

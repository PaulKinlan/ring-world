# 2026-12-08 fix-237-surfaces-workspace (issue #237)

Tool: Antigravity (Gemini 4 Neon XHigh). Branch: `antigravity/fix-237-surfaces-workspace`.

## What I did

- Added `tools/surfaces/package.json` (`@arcward/tool-surfaces`, `layer: 8`, scripts `typecheck`, `lint`, `test: "node --test pack.test.ts"`), `tools/surfaces/src/index.ts` (re-exporting the tool modules to satisfy `tools/check/src/layers.ts`), `tools/surfaces/turbo.json` (extending root `turbo.json` with inputs covering `*.ts`, `src/**`, and `$TURBO_ROOT$/assets/surfaces/**`), added `"globalDependencies": ["assets/surfaces/**"]` to root `turbo.json` so asset-only edits select `@arcward/tool-surfaces` under `turbo run ... --affected` in PR checks, updated `tools/surfaces/tsconfig.json` to include `src/**/*.ts`, and added the single workspace importer entry `tools/surfaces: {}` in `pnpm-lock.yaml` (zero external dependencies added or changed).

## Verification

- `pnpm install --frozen-lockfile`: PASS (26 workspace projects; 0 external dependency changes).
- `TURBO_SCM_BASE=origin/main pnpm check`: executes `@arcward/tool-surfaces#typecheck`, `#lint`, and `#test` (`8/8` tests incl. full verification of all 104 committed files under `assets/surfaces/`) plus `node tools/check/src/cli.ts`: PASS.
- Verified with `TURBO_SCM_BASE=HEAD turbo run test --affected --dry=json`:
  - Editing a non-asset file (`packages/rng/src/index.ts`) selects only `@arcward/rng` and its workspace dependents (zero extra packages).
  - Editing only `assets/surfaces/manifest.json` selects `@arcward/tool-surfaces` and invalidates its test cache (`HIT -> MISS`, 115 tracked inputs), so corrupted surface assets fail pre-merge `pnpm check`.

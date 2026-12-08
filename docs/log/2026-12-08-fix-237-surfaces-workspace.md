# 2026-12-08 fix-237-surfaces-workspace (issue #237)

Tool: Antigravity (Gemini 4 Neon XHigh). Branch: `antigravity/fix-237-surfaces-workspace`.

## What I did

- Added `tools/surfaces/package.json` (`@arcward/tool-surfaces`, `layer: 8`, scripts `typecheck`, `lint`, `test: "node --test pack.test.ts"`), `tools/surfaces/src/index.ts` (re-exporting the tool modules to satisfy `tools/check/src/layers.ts`), `tools/surfaces/turbo.json` (extending root `turbo.json` with inputs covering `*.ts`, `src/**`, and `$TURBO_ROOT$/assets/surfaces/**`), updated `tools/surfaces/tsconfig.json` to include `src/**/*.ts`, and added the single workspace importer entry `tools/surfaces: {}` in `pnpm-lock.yaml` (zero external dependencies added or changed).

## Verification

- `pnpm install --frozen-lockfile`: PASS (26 workspace projects; 0 external dependency changes).
- `TURBO_SCM_BASE=origin/main pnpm check`: executes `@arcward/tool-surfaces#typecheck`, `#lint`, and `#test` (`8/8` tests incl. full verification of all 104 committed files under `assets/surfaces/`) plus `node tools/check/src/cli.ts`: PASS.
- Cache invalidation verified with `turbo run test --filter=@arcward/tool-surfaces --dry=json`: tracks all `115` input files (`tools/surfaces/` + all 106 files in `assets/surfaces/**`) and transitions `HIT -> MISS` immediately when `assets/surfaces/manifest.json` changes (ensuring `pnpm check:all` / `Main` and `pnpm test tool-surfaces` never serve stale cache on asset edits; note Turbo 2's `--affected` package filter only considers package-local paths + `globalDependencies`, so `pnpm check:all` is what validates asset-only edits).

# 2026-12-08 fix-149-render-deps

Tool: Antigravity (Gemini 4 Neon). Issue #149 (`found`, `size-S`, `dependencies`), branch
`antigravity/fix-149-render-deps`.

## What I did

- Added `@arcward/content` (layer 2) and `@arcward/ringspec` (layer 3) as `workspace:*`
  dependencies of `@arcward/render` (layer 6) in `packages/render/package.json`.
- Updated the layer dependency line in `packages/render/AGENTS.md` to list
  `@arcward/content` and `@arcward/ringspec`.
- Updated only the two workspace importer link entries under `packages/render` in
  `pnpm-lock.yaml` (preserving all external/Linux optional package entries untouched) and
  verified with `pnpm install --frozen-lockfile`.
- Kept this pull request strictly to dependency declaration and lockfile updates per
  `AGENTS.md` (switching `packages/render/src/terrain/materials.ts` and `stream.ts` off
  their local fallbacks belongs in a separate task/follow-up PR once this merges).

## Checks

- `pnpm install --frozen-lockfile`: PASS (lockfile up to date; `content` and `ringspec`
  workspace symlinks created in `packages/render/node_modules/@arcward/`).
- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files).
- `pnpm --filter @arcward/render typecheck && pnpm --filter @arcward/render lint && pnpm test render`: PASS (17/17 test files, 74/74 tests).

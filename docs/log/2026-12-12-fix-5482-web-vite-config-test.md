# 2026-12-12 — Fix #5482: Include Root-Level `*.config.test.ts` in `@arcward/web` Vitest, TypeScript, and Turbo Configs

- **Issue:** #5482 (`apps/web/vitest.config.ts and tsconfig.node.json exclude root-level vite.config.test.ts`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5482-web-vite-config-test`

## Root Cause

`apps/web/vitest.config.ts` set `nodeInclude: ['src/**/*.test.ts', 'dev/**/*.test.ts']`, `apps/web/tsconfig.node.json` set `"include": ["dev/**/*.ts", "*.config.ts"]`, and `apps/web/turbo.json` tracked only `"*.config.ts"` in `typecheck`, `test`, and `test:node` inputs. As a result, root-level config test files (`vite.config.test.ts`, `vitest.config.test.ts`) were excluded from `pnpm --filter @arcward/web test:node`, `pnpm --filter @arcward/web typecheck`, and Turbo task cache inputs.

## Changes

- `apps/web/vitest.config.ts`: added `'*.config.test.ts'` to `nodeInclude`.
- `apps/web/tsconfig.node.json`: added `'*.config.test.ts'` to `include`.
- `apps/web/turbo.json`: added `'*.config.test.ts'` to `typecheck`, `test`, and `test:node` `inputs`.
- `apps/web/vitest.config.test.ts`: added a root-level regression test verifying that `*.config.test.ts` is discovered and executed by the `node` Vitest project, typechecked by `tsconfig.node.json`, and tracked by `turbo.json`.

## Verification

- `pnpm exec biome check apps/web/vitest.config.ts apps/web/vitest.config.test.ts apps/web/tsconfig.node.json apps/web/turbo.json`
- `pnpm --filter @arcward/web exec vitest list --project node | grep config.test` — lists `vitest.config.test.ts` (and will automatically discover `vite.config.test.ts` when `#5442` lands).
- `pnpm --filter @arcward/web run typecheck` and `pnpm --filter @arcward/web exec vitest run --project node vitest.config.test.ts`
- `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on latest commit with `origin/main` merged in.

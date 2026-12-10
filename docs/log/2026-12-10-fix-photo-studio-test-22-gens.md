# 2026-12-10 — Fix `photo-studio.test.ts` after `#3181` registered `sea-stacks-v1` & `limestone-cenotes-v1`

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/fix-photo-studio-test-22-gens`

## Root Cause
PR `#3181` (`sea-stacks-v1`, `limestone-cenotes-v1`) merged onto `main` right after PR `#3249` (`Photo Studio v4`), so `formatGeneratorLabel` now dynamically resolves their registered `listWorldGenerators()` labels (`'Sea-Stack Headland Coast'` and `'Turquoise Cenote Karst'`) rather than title-casing unknown slugs.

## Fix
- Updated `apps/web/src/photo-studio/photo-studio.test.ts:665-668` to assert `'sea-stacks-v1'` and `'limestone-cenotes-v1'` match `listWorldGenerators()` and to test unknown-slug title-casing with `'unregistered-future-biome-v9'`.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/web/src/photo-studio/photo-studio.test.ts`: PASS
- `pnpm --filter @arcward/web typecheck`: PASS
- `@arcward/web` Node Vitest (`src/photo-studio/photo-studio.test.ts`, `src/expedition-journal/expedition-journal.test.ts`): PASS

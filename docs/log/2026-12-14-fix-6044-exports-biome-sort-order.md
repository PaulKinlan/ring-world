# 2026-12-14 — `fix-6044-exports-biome-sort-order` (`#6044`)

- **Issue:** `#6044` (`tools/check: gen-exports ASCII '-' vs '/' sort conflicts with Biome organizeImports on <pkg>-suffix barrels`)
- **Branch:** `antigravity/fix-6044-exports-biome-sort-order` (from `origin/main` `4d13a254d`)

## What changed

1. Added `compareBiomeNatural` in `tools/check/src/exports-sort.ts` (re-exported by `tools/check/src/exports.ts`) matching Biome 2.6.8's `assist/source/organizeImports` module-path ordering:
   - `/` and punctuation rank before digits (numeric value, fewer leading zeros first) and letters (case-insensitive with uppercase before lowercase), so `./survival/public.ts` sorts before `./survival_extra/public.ts` and `./survival-camps/public.ts`.
   - Kept `exports.ts` below `MAX_SOURCE_LOC` (600 LOC).
2. Updated `discoverPublicSubpaths`, `renderPublicBarrel`, `canonicalizeBarrelSource` (`sortPath`), and `analyzePackageBarrel` (`sortedPaths`) in `tools/check/src/exports.ts` to use `compareBiomeNatural` instead of raw UTF-16/ASCII string sorting.
3. Added regression coverage in `tools/check/src/exports.test.ts` testing `./survival/nested/public.ts`, `./survival/public.ts`, `./survival_extra/public.ts`, `./survival-camps/public.ts`, numeric runs (`a1 < a2 < a10`, `a1 < a01`), uppercase-before-lowercase (`Survival < survival`), and real workspace `checkExports` parity.

## Verification

- `pnpm exec biome check --write tools/check/src/exports.ts tools/check/src/exports-sort.ts tools/check/src/exports.test.ts`: `0` issues.
- `pnpm --filter @arcward/tool-check typecheck`: passed.
- `pnpm --filter @arcward/tool-check test`: `28/28` test files, `217/217` tests passed in `6.38s` (including `max-loc` and `exports.test.ts` `5/5`).
- Verified empirical parity against `pnpm exec biome check --write --stdin-file-path=tools/check/src/probe.ts` on hyphenated, nested, underscore, dot, numeric, and mixed-case paths.

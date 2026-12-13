# 2026-12-13 · `worldgen-flora-and-province-mutations` (#5673)

- **Owner:** `[antigravity collector-auth gemini-4-neon]`
- **Branch:** `antigravity/feat-5673-worldgen-flora-province-mutations`
- **Issue:** `#5673` (Wave 40 Pillar 2A, Design 72 §4.1–§4.2)
- **Status:** In progress (draft PR opened to lock `#5673`)

## Plan

1. Add deterministic `FloraGrammar` and `deriveStarPigmentPalette` / `deriveFloraGrammar` in `packages/worldgen/src/life/tree-of-life/flora-grammar.ts` (`<= 600` LOC) with unit tests in `flora-grammar.test.ts` and re-exports via `tree-of-life/{index,public}.ts`.
2. Add deterministic 5-archetype alien canopy mesh builder `growAlienCanopyMesh` in `packages/worldgen/src/life/shapes/alien-canopies.ts` (`<= 600` LOC) with unit tests in `alien-canopies.test.ts`, thin archetype dispatch in `grow.ts` (`<= 898` LOC frozen cap), optional frond-card site hint support in `foliage.ts` (`<= 600` LOC), and re-exports via `shapes/public.ts`.
3. Add deterministic continuous `RingProvinceMutation` table (`deriveRingProvinceMutations`) over all 19 PBR surfaces (`0..18`) in `packages/worldgen/src/context/province-mutations.ts` (`<= 600` LOC) with unit tests in `province-mutations.test.ts` and re-exports via `context/public.ts`.
4. Verify zero heightfield golden changes (`packages/worldgen/src/terrain/golden.test.ts`), record measured timings and budgets, and pass `pnpm check`.

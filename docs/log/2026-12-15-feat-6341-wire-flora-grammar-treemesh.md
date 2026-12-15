# 2026-12-15 — Wire per-ring `FloraGrammar` into `genTreeMesh` for non-canonical rings (`#6341`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/feat-6341-wire-flora-grammar-treemesh`
- **Issue:** `Closes #6341`

## Progress

- Claimed `#6341`, opened draft PR, inspecting `packages/worldgen/src/life/**` (`shapes/job.ts`, `tree-of-life/assemblage.ts`, `tree-of-life/flora-grammar.ts`) and `packages/worldgen/src/terrain/golden-cases.ts` / `golden.test.ts` to verify canonical vs non-canonical ring mapping.

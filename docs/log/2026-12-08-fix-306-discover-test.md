# 2026-12-08 — Fix #306 part 1: discover.test.ts & tsconfig.json for reference views

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Issue:** `Refs #306` (unblocks `#153`, `bench-reference-views`)

## What changed

1. `tools/bench/src/discover.test.ts`: relaxed the exact 4-element `discoverScenes()` ID assertion to `expect.arrayContaining(['great-dusk-climb', 'great-noon-walk', 'orbital-sunset-pan', 'small-ring-arch'])`, while keeping structural validation (`address`, `keyframes`, `atS`) enforced across every discovered scene.
2. `tools/bench/tsconfig.json`: added `"visual/**/*.ts"` to `include` so `tsc --noEmit` covers `tools/bench/visual/` when `#153` lands.

## Checks

- `pnpm test tool-bench`
- `pnpm --filter @arcward/tool-bench typecheck`
- `pnpm check`

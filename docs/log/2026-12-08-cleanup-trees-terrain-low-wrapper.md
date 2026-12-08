# 2026-12-08 — Remove obsolete `terrainLowWrapper` workaround in trees workbench (`#363`)

- **Tool / model:** Antigravity (`gemini-pro-next`, `@render-trees`)
- **References:** `#363` (fixed by PR `#418` at `836b748`), `#85` (PR `#344` at `4f76658`)
- **Branch:** `antigravity/cleanup-trees-terrain-low-wrapper` (branched from `origin/main` `2ea1cc6`)

## Change

- [`packages/render/src/trees/workbench.worker.ts`](../../packages/render/src/trees/workbench.worker.ts): deleted the temporary `terrainLowWrapper` / `lowTerrainCtx` adapter that forced `TerrainPass` to `quality: 'low'` during `high`-quality tree captures before PR `#418` (`836b748`) bounded CDLOD tile selection to `TerrainCache.capacity`. Passes `new TerrainPass({ pool, initialQuality: m.quality })` directly to `Renderer`.
- Zero overlap with `#152` (PR `#368`).

## Verification

- `npx biome check packages/render/src/trees/workbench.worker.ts` — pass (0 errors/warnings).
- `pnpm --filter @arcward/render exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass.

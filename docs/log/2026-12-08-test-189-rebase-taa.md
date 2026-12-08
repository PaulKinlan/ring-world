# Floating-Origin Rebase Safety Audit & WebGPU Regression Tests (`#189`)

- **Tool:** Antigravity (swarm worker `render-taa`)
- **Date:** 2026-12-08
- **Issue:** Closes `#189`
- **Branch:** `antigravity/test-189-rebase-taa`

## Audit Summary

Verified every temporal pass and prepass motion consumer across the render graph:
1. **`FrameUniformWriter` (`packages/render/src/frame/{uniforms.ts,view.ts,camera.ts}`):** Computes float64 `(dx, dy, dz)` via `deltaAlong(...)` directly between camera poses (independent of `REBASE_M = 1000` floating-origin shifts) and writes camera-relative unjittered `frame.prevViewProj`.
2. **Resolve TAA (`packages/render/src/resolve/resolve.wgsl`):** Reprojects via camera-relative `frame.prevViewProj * frame.invViewProj` or prepass `motion`.
3. **Prepass motion writers (`terrain/pass.ts`, `groundcover/pass.ts`, `trees/pass.ts`):** All transform `prevCamRelPos` in the current origin frame through `frame.prevViewProj`.
4. **GTAO & Volumetric Clouds (`PR #364` `ambient/gtao.wgsl`, `PR #366` `clouds/{pass.ts,wgsl-common.ts}`):** Both reproject via camera-relative `frame.prevViewProj` (and wrap periodic weather in float64 `wrapPeriod`).
5. **Cascaded Shadow Maps (`shadows/cascades.ts`, `shadows/heightfield-math.ts`):** Snap texel grids in float64 world coordinates before subtracting camera position.

## Changes

- `packages/render/src/resolve/rebase.browser.test.ts`:
  - Test 1 drives `Renderer` + `HifiTargets` + `PrepassPass` + `TerrainPass` + `SceneCopyPass` + `ResolvePass` (`?flags=render-hifi,taa`) across `REBASE_M = 1000` (`768 -> 1018 m` in `50 m` steps `< TELEPORT_RESET_M = 100 m`, forcing `r.stats.rebases` `0 -> 1` mid-sequence) vs an identical-world, identical-jitter reference pre-anchored at `1020 m` (`rebases` `1 -> 1`). Verifies `teleported === false`, GPU `rg16float` `motion` delta `<= 0.01 px` across every terrain pixel, and smear-free TAA output match (`meanAbsLumaDiff < 0.005`) immediately on and after the rebase frame with `0` WebGPU errors.
  - Test 2 crosses both the `ts = 0` wrap seam and `REBASE_M` on undulating `generateSyntheticTile` Great Ring (`R = 9.6e11 m`) terrain with `ResolvePass` active, verifying `0` WebGPU validation errors, `0` unexpected teleports, and clean terrain coverage.
- `docs/log/2026-12-08-test-189-rebase-taa.md`: this log.

## Verification

- `pnpm --filter @arcward/render exec biome check src/resolve/rebase.browser.test.ts`: passed (`0` errors).
- `pnpm --filter @arcward/render typecheck`: passed.
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/rebase.browser.test.ts`: **1/1 file, 2/2 tests passed in `1076 ms` (`2.05 s` total)** on `apple · metal-3`.

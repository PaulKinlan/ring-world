# Work Log — `perf(render/terrain)` Steep Valley Wall Fragment & Triplanar Pruning (`#1579`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Issue:** Closes `#1579`
- **Branch:** `antigravity/perf-1579-terrain-steep-wall`
- **Owned files touched (`3`):**
  - `packages/render/src/terrain/terrain-material.wgsl`
  - `packages/render/src/terrain/materials/materials.test.ts`
  - `docs/log/2026-12-09-perf-1579-terrain-steep-wall.md`

## Root Cause (Isolated by Metal 3 Ablation)

On steep close-up cliffs (`ref-into-the-ground`, `1920x1080`, `quality: 'high'`), Chrome Metal 3 ablation isolated **`+1.95 ms` to `+2.25 ms` in `gpu.terrain`** (`3.593 ms` with `surfaces` vs `1.645 ms` with `no-surfaces`, vs `3.155 ms` with `no-render-shadows`) and **`+0.39 ms` in `gpu.prepass`** (`2.156 ms` vs `1.764 ms`):

- On `high` (`maxLayers = 4`), `evaluateTerrainSurfaceGrad` evaluated `surfaceSampleLayer` across all 4 slots (`> 0.002`) with 3-axis triplanar (`triWeights > 0.004`) across all layers out to `1600 m` (`macroFadeEndM`) and overlapped `useFine + useMacro` `surfaceHrTex` + `surfaceNormalTex` `textureSampleGrad` fetches (`24–48` samples/pixel on grazing cliff walls).
- `evaluateTerrainSurfacePrepassGrad` sampled fine detail out to `surfaceMat.distances.y = 360 m` despite only feeding GTAO (`< 220 m`) and contact shadows (`< 40 m`).

## Changes (`terrain-material.wgsl`)

1. **Dominant-layer triplanar & minor-axis pruning (`surfaceSampleLayer`, `evaluateTerrainSurfaceGrad`):**
   - Raised `activeWeight` early-out (`0.002 -> 0.025`, prepass `0.03`), tapered 3rd/4th minor layers smoothly to top-2 across `75..135 m`, restricted triplanar (`triFactor`) to the dominant active layer (`sampleW >= maxTop - 1e-6` and `>= 0.18`), pruned minor triplanar axes `< 0.06` (`wTri`), and faded triplanar distance cleanly over `100..260 m`.
2. **Mip/macro overlap & prepass horizon pruning (`surfaceSamplePlanar`, `evaluateTerrainSurfaceGrad`, `evaluateTerrainSurfacePrepassGrad`):**
   - Capped fine 3 m tiling fade to `min(surfaceMat.distances.y, 220.0)` in both `evaluateTerrainSurfaceGrad` and `evaluateTerrainSurfacePrepassGrad` (aligning prepass to its `< 220 m` GTAO horizon).
   - Tapered `macroFade` smoothly to `min(surfaceMat.distances.w, 520.0)` where analytical `gMid` (`32 m`) + `gFar` (`128 m`) geological rock grain + strata already take over, and skipped redundant macro `surfaceHrTex` taps (`sampleMacroHr`) when `useFine` is active or on minor axes (`wTri < 0.35`).

## Apple Metal 3 Hardware Benchmarks (`chrome 159.0.8154.6`, `headless`, unquantized timestamps, `0` errors)

- **`ref-into-the-ground` (`1080p high`):**
  - Before (`ablate-terrain.ts` on `117ab4ba`): `gpu.terrain = 3.593 ms` (`p95 = 4.650 ms`), `gpu.prepass = 2.156 ms`, `TOTAL gpu.* = 8.159 ms` (and `3.892 / 4.927 ms` with 19 M2–M6 flags at `3593c8d1`).
  - After (`verify-1579.ts`): **`gpu.terrain = 2.502 ms` (`p95 = 3.377 ms`, `-1.091 ms` / `-30.4%` vs `117ab4ba`)**, `TOTAL gpu.* = 7.242 ms` (`< 8.0 ms` threshold!), `errs = 0`.
- **`ref-under-the-plate` (`1080p high`):**
  - `gpu.terrain = 1.664 ms` (`p95 = 1.946 ms`, down from `2.139 / 2.938 ms` at `3593c8d1`, `-22.2%`), `TOTAL gpu.* = 5.774 ms`.
  - Visual baseline parity vs `PR #1447` Metal 3 `ref-under-the-plate.png`: **`0.0768%` diffRatio** (limit `2.50%`, `PASS`).
- **`great-noon-walk` (`1080p high` & `1440p hero`):**
  - `1080p high`: `gpu.terrain = 1.877 / 2.370 ms`, `TOTAL gpu.* = 5.972 ms`, `errs = 0`.
  - `1440p hero`: **`gpu.terrain = 2.041 / 3.057 ms`** (`< GPU_PASS_BUDGETS_MS.hero.terrain = 2.200 ms`), `TOTAL gpu.* = 7.403 ms` (`< 12.0 ms`), `errs = 0`.
- **`ref-into-the-ground` (`1080p low`):** `gpu.terrain = 1.958 / 2.359 ms`, `gpu.prepass = 1.075 / 1.307 ms`, `TOTAL gpu.* = 5.127 ms`, `errs = 0`.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render exec biome check src/terrain/materials/materials.test.ts`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: PASS
- `pnpm exec turbo run typecheck lint --affected`: PASS (`4 successful, 4 total`)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`119 passed (119)`, `756 passed (756)`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/materials/materials.browser.test.ts`: PASS (`1 passed`, `2 passed (327 ms)`)
- `pnpm --filter @arcward/web build`: PASS (`built in 1.27s`)

# 2026-12-10 — M5/M6 3D GLB Hero Models Render Pass Polish (`?flags=models`)

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-render-models-glb-polish`
**Refs:** `#4929`, `#3353`, `#1102`

## What I Built
Polished the 3D GLB Hero Models render pass (`packages/render/src/models/**`) serving all 67 committed runtime 3D GLBs (M5 shelters/workbenches/hubs + M6 launch gantries/jump gates/orbital ships), preserving 100% of existing WASM, GLB, LOD, store, and PBR shader invariants:

- **Star-Tinted Grazing Silhouette Rim & Hue-Preserving HDR Cap (`model.wgsl.ts`):**
  - Exported `MODEL_HDR_CAP = 3.2` and `MODEL_SHADER_F16_WGSL = buildModelShaderWgsl(undefined, true)`.
  - Added `clampModelHdr(rgb: mvec3)` (proportional hue-preserving clamp at `3.2`) and a power-free `mf16`/`mvec3` star-tinted sunlit Fresnel silhouette rim (`modelSilhouetteRim`, strictly `0` at night and in shadow; zero `pow()`, zero derivatives, strictly ordered `smoothstep(lo < hi)`) across metallic, trim, stone, and glass materials.
- **Multi-Tile O'Neill Option B Glass-Strip Guard & Pipeline Telemetry (`pass.ts`):**
  - Exported `MODEL_ONEILL_SEAM_MARGIN = 0.015` and `isModelPlacementInOneillWindow(ring, pos)` using `absS(pos)` + `floorMod` from `@arcward/core` and `windowBandPairCount` / `isOneillWindowStrip` from `../sky/oneill.ts` (multi-tile `ts0 > 0` safe, normalizing even `6` & odd `3` Option B bands -> `3L+3W` with `1.5%` seam margin).
  - Exposed `usingF16`, `pendingSpecializedPipelineCount`, and `waitForPendingPipelines()` (woken on specialized compile completion, re-`init()`, and mid-flight `destroy()`).
- **Tests (`model.wgsl.test.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
  - Pinned HDR cap, silhouette rim, zero `pow()`/derivatives, Option B even `6`/odd `3` + multi-tile `ts0 > 0` glass exclusion, `usingF16`, and `waitForPendingPipelines()` (including mid-flight `destroy()` and real Apple Metal 3 WebGPU settling).

## Verification & Measurements (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `wgsl`, `models`, `perf-now`, `pr-quality-guards`)
- `biome check` (`5` touched files in `packages/render/src/models/`): **0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/models/` + `src/frame/passes.test.ts`): **9/9 files, 69/69 PASS (`908 ms`)** — includes `glb-wasm.test.ts` across every committed `assets/models/*.glb`, `wasm.test.ts` (`2,000 instances preparePrepass norm = 0.0655 ms`), `model.wgsl.test.ts` (`8/8`), and `pass.test.ts` (`9/9`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/models/pass.browser.test.ts`): **1/1 file, 12/12 PASS (`2,510 ms`, `0` GPU validation errors, `usingF16 = true`, `pendingSpecializedPipelineCount = 0`, `eqMaxDiff = 0.00e+0`)** — `4,096` instances prepare median `0.080 ms`; `64` mixed PBR roles `1080p p50 = 0.7389 ms (p95 = 0.7734 ms)`, `1440p p50 = 1.1795 ms (p95 = 1.2513 ms)`.

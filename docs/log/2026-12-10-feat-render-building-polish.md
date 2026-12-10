# 2026-12-10 — M5 Modular Building Structures Render Polish (`?flags=building`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-building-polish`
- **Owned Scope:** `packages/render/src/building/**` + this log file (zero edits to `packages/core`, `packages/render/src/index.ts`, WASM kernels, or `apps/`).

## What Changed

1. **Power-Free Architectural Specular, Sunlit Bevel Rim & Hue-Preserving HDR Cap (`packages/render/src/building/building.wgsl`):**
   - Replaced `pow(max(ndoth, 1e-6), specPow)` with a power-free multi-roughness Schlick architectural specular lobe (`mix(ndh8, ndh32, smoothstep(0.2, 0.9, oneMinusRough))`), leaving zero `pow()` calls and zero derivatives in both `f32` and `shader-f16` variants.
   - Added a power-free sunlit architectural bevel rim highlight (`sunRim`, quartic `omv2 * omv2`, strictly `0` in shadow or at night).
   - Wired `bParams.config.z` (`motionScale`) into calm WCAG-safe (`0.18 Hz`, `<= 7%`) hearth/beacon warmth breathing that freezes bit-exact (`pulse === 1.0`) under `reducedMotion`.
   - Added hue-preserving `clampBuildingHdr(rgb)` (`BUILDING_HDR_CAP = 3.2`, pre-cast `[0, 65000]` overflow guard).
2. **Multi-Tile `absS(pos)` O'Neill Option B `3L+3W` Glass-Strip Guard (`packages/render/src/building/batch.ts`):**
   - Added `isBuildingPosInOneillWindow(ring, pos)` using `absS(pos)` + `floorMod`, normalizing even `6`, odd `3`, and defaulted `oneill-banded-v1` -> `3` pairs (`false` on Open Rings & Option A).
   - Added optional `ring` parameter to `packBuildingBatchInto(...)` so Option B glass window strips filter cleanly without impacting the untouched WASM fast path on Open Rings & Option A.
3. **Pass Polish (`packages/render/src/building/pass.ts`):**
   - Exported `BUILDING_HDR_CAP = 3.2`, `BuildingPassOptions`, and named `createBuildingPass(opts?)`.
   - Added `reducedMotion` and `pendingSpecializedPipelineCount` getters; upgraded both coalesced and standalone `applySharedColorViewport` calls to full 5-arg form (`internalWidth`, `internalHeight`, `ctx.width`, `ctx.height`).
4. **Tests (`building.test.ts`, `pass.browser.test.ts`):**
   - Pinned `BUILDING_HDR_CAP`, zero `pow()`/derivatives, strictly ordered `smoothstep(lo < hi)`, multi-tile Option B glass-strip exclusion, `reducedMotion`, and `pendingSpecializedPipelineCount` / `waitForPendingPipelines()`.
   - Added an `isSoftwareWebGpuAdapter`-guarded real Apple Metal 3 Chromium WebGPU test verifying `BUILDING_SHADER_F16_WGSL`, `usingF16`, exact `0`-byte `reducedMotion` freeze across `+60 s`, Option B glass-bay exclusion, and `0` WebGPU validation errors.

## Verification & Measurements

- `pnpm exec biome check packages/render/src/building/`: **10 files, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/building/ src/frame/passes.test.ts`: **3/3 files, 17/17 PASS** (`building-wasm` pack 2048 = `0.0477 ms`, pack 1024 = `0.0496 ms`, `factor = 1.00`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/building/pass.browser.test.ts` (real Apple Metal 3): **1/1 file, 4/4 PASS (`1,952 ms`, `0` WebGPU validation errors; 1080p 512 parts `p50 = 0.1420 ms`, 1440p 1024 parts `p50 = 0.3184 ms`, `p95 = 0.3218 ms`, `f16 = true`, `sw = false`, `frozenDiffBytes = 0`, `optionBFiltered = true`)**


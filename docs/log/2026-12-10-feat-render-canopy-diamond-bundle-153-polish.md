# Session Log: Cohesive Airborne Particle Bundle (`canopy-spores` + `diamond-dust`) Hardening (PR #153)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-canopy-diamond-bundle-153-polish`
- **Scope:** Strictly `packages/render/src/canopy-spores/{placement.ts,canopy-spores.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` and `packages/render/src/diamond-dust/{placement.ts,diamond-dust.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` (zero edits to `.wat`/`.wasm` binaries, `packages/core`, other passes, prior logs, or `pnpm-lock.yaml`).

## Changes Made

### 1. `packages/render/src/canopy-spores/`
- **`placement.ts`:**
  - Exported zero-allocation overflow-safe `wrapCanopySporesAbsS(pos, circM)` using `ts0 * TILE_BASE_M + s` fast-path on finite values (preserving 0-ULP TS/WASM parity including 1 AU rings) and exact modular reduction when `ts0 = 1e305` overflows `float64` (`-0 -> 0`).
  - Normalized trimmed lowercase generator IDs in `resolveCanopySporesGeneratorId` and trimmed lowercase `'wrecked'` checks in `isWreckedRing`.
  - Guarded non-finite `worldSM`, `circumferenceM`, and `driftMarginM` in `isCanopySporesInOneillWindow`.
- **`canopy-spores.wgsl`:**
  - Zero-initialized `VOut` and added ordered vertex-stage culling (`z = 0.0`, zero self-equality) for zero/non-finite glow gain, radius, or fade; clamped `maxRange = max(cs.sporeParams.y, 1.0)` to preserve `smoothstep(lo < hi)`.
  - Added Metal-3-fast-math-safe ordered-comparison `clampCanopySporesHdr(rgb, maxHdr)` preserving golden pollen / dusk emerald-amber hue without NaN/Inf leak.
- **`pass.ts`:**
  - Fixed both coalesced and standalone `applySharedColorViewport` calls from legacy 3-arg `(enc, w, h)` to unified 5-arg `(enc, targetW, targetH, ctx.width, ctx.height)`.
  - Computed `canCoalesce`, `hasStandalone` (requiring `typeof ctx.encoder.beginRenderPass === 'function'`), and `#layout` before packing or `writeBuffer`, allowing coalesced draws without standalone views.
  - Wrapped standalone `rp?.end()` in nested `try/finally` so attachment views always clear.
  - Added `#initToken`-guarded `shader-f16 -> f32` and async-to-sync pipeline compilation fallbacks.
  - Added zero-allocation bit-exact `Uint32Array` upload deduplication on both `#uniformBuffer` and `#storageBuffer`, exposing `lastUploadedBytes` (`0` on steady `reducedMotion` frames).

### 2. `packages/render/src/diamond-dust/`
- **`placement.ts`:**
  - Exported overflow-safe `wrapDiamondDustAbsS(pos, circM)` keeping `ts0 = 1e305` finite and wrapped in `[0, circM)` (`-0 -> 0`).
  - Guarded invalid ring/view dimensions up front, normalized trimmed lowercase `'wrecked'` + `wrecked === true`, switched `animTimeS` from `safeTime % 3600` to `floorMod(safeTime, 3600)` (fixing negative `timeS`), and guarded non-finite `worldS`/`radiusM` in `isDiamondDustInOneillWindow`.
- **`diamond-dust.wgsl`:**
  - Zero-initialized `VOut` and added ordered vertex-stage culling (`z = 0.0`, zero self-equality) for zero/non-finite strength, weight, or radius.
  - Added Metal-3-fast-math-safe ordered-comparison `clampDiamondDustHdr(rgb, maxHdr)` preserving cyan/gold diffraction hue without NaN/Inf leak.
- **`pass.ts`:**
  - Exported `DIAMOND_DUST_SHADER_F16_WGSL`, added `#initToken`-guarded `shader-f16 -> f32` and async-to-sync compile fallbacks, guarded `setRing` against non-object input, and fell back to `ctx.ring` / `ctx.view.timeS`.
  - Fixed `writeBuffer` to honor `byteOffset` and added zero-allocation bit-exact `Uint32Array` upload deduplication on both `#uniformBuffer` and `#storageBuffer`, exposing `lastUploadedBytes` (`0` on steady `reducedMotion` frames).

## Verification & Measurements
- `./node_modules/.bin/biome check packages/render/src/canopy-spores/ packages/render/src/diamond-dust/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/canopy-spores/ src/diamond-dust/pass.test.ts src/frame/passes.test.ts`): **4/4 files, 17/17 PASS (`1.08 s`)**
  - `canopy-spores` warm `packCanopySporesInto`: **`0.0019 ms/frame`** (budget `< 0.05 ms`)
  - `canopy-spores` WASM 0-ULP parity: **warm `0.52 us` vs TS `2.45 us` (`4.67x`); cold `5.92 us` vs TS `10.86 us` (`1.84x`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/canopy-spores/pass.browser.test.ts src/diamond-dust/pass.browser.test.ts`): **2/2 files, 4/4 PASS (`2.25 s`, `0` GPU errors)**
  - `canopy-spores` 1080p high: **`normalised=0.0387 ms/frame`** (`f16=true`, `coalesced=true`, `spores=128`, `cacheHit=true`, `probes=0`, `software=false`, `lastUploadedBytes === 0` under `reducedMotion`)
  - `diamond-dust` 1080p high: **`warm frame CPU=0.085 ms`** (`f16=true`, `crystals=109`, `cacheHit=true`, `sw=false`, `lastUploadedBytes === 0` under `reducedMotion`)

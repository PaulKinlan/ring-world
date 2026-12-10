# 2026-12-10 — Sky Riders Polish (`?flags=sky-riders`, order 236)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-sky-riders-polish`
- **Scope:** `packages/render/src/sky-riders/{placement.ts,sky-riders.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log.

## What Changed
1. **`placement.ts`:**
   - Exported `SKY_RIDERS_MAX_HDR = 3.2`, overflow-safe `wrapSkyRidersAbsS(pos, circM)` (avoids `pos.ts0 * TILE_BASE_M` overflow at `ts0 = 1e305`), and `safeSkyRidersDeltaS(fromAbsS, toAbsS, circM)`.
   - Added `lastUploadedBytes` to `SkyRidersPassStats` and verified O'Neill Option B exclusion across both explicit `bands = 6` and defaulted `oneill-banded-v1` rings.
2. **`sky-riders.wgsl`:**
   - Added `SR_MAX_HDR = 3.2` and Metal-3-`-ffast-math`-safe ordered-comparison `f32` hue-preserving `clampSkyRidersHdr(rgb, SR_MAX_HDR)` (zero self-equality checks).
   - Zero-initialized `VOut` before early vertex cull, sanitized `craft.hullPhase.rgb`/`craft.glowCloak.rgb` before `sr_v3` (`f16`) casts, and added ordered range guards on `frame.sunDir.w` and `frame.sunColor.rgb`.
3. **`pass.ts`:**
   - Replaced ALL bare `GPUShaderStage.*` / `GPUBufferUsage.*` WebGPU globals with spec-exact numeric bitflag constants so headless `init()` works with zero WebGPU globals.
   - Exported prebuilt `SKY_RIDERS_SHADER_F16_WGSL` and added generation-guarded `shader-f16 -> f32` pipeline compile fallback in `init()`.
   - Moved `coalesced` (`shared?.encoder && shared.hasDepth && shared.hasReadOnlyDepth !== true && hifiCtx.prepassRan !== true`), standalone `ctx.colorView`/`ctx.depthView`/`ctx.encoder`/`beginRenderPass`, and `!ctx?.view || !ctx.frameUniforms` checks BEFORE packing or `writeBuffer`.
   - Applied unified 5-arg `applySharedColorViewport(...)` on BOTH coalesced and standalone render passes.
   - Added zero-alloc bit-exact `Uint32Array` dedup on BOTH `#paramsData` and `#scratch.instances` (`lastUploadedBytes === 0` steady-state under `reducedMotion`, reset cleanly in `init()`/`destroy()`/`encode()`) and exposed `lastUsedF16`.

## Verification
- `./node_modules/.bin/biome check packages/render/src/sky-riders/`: 5 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/render --project node src/sky-riders/pass.test.ts src/frame/passes.test.ts`: 2/2 files, 7/7 PASS (`1.11 s`, `CPU pack = 0.0435 ms` vs `0.25 ms` real budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/sky-riders/pass.browser.test.ts` (real Apple Metal 3): 1/1 file, 3/3 PASS (`170 ms`, `1920x1080 high f16=true software=false p50=0.0932 ms p95=0.0938 ms` vs `0.8 ms` cap, `0` GPU validation errors, `lastUploadedBytes === 0`, `lastUsedF16 === true`)

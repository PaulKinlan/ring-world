# 2026-12-10 — Craft Sonic Cone Polish (`?flags=craft-sonic-cone`, order 347)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-craft-sonic-cone-polish`
- **Scope:** `packages/render/src/craft-sonic-cone/{model.ts,sonic-cone.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log.

## What Changed
1. **`model.ts`:**
   - Exported `CRAFT_SONIC_CONE_MAX_HDR = 2.8` (matching `SC_MAX_HDR` in `sonic-cone.wgsl`) and overflow-safe `safeSonicConeDeltaS(from, to, circM)` (exact `deltaPosS` fast-path on canonical tile-quantised rings with modular `TILE_BASE_M` fallback on non-quantised cylinder circumferences and extreme `ts0` values).
   - Replaced raw `deltaPosS(...)` with `safeSonicConeDeltaS(...)`, guarded nullish `viewPos`, and switched `animTime` wrapping to `floorMod(safeTime, 1024)` (still strictly `0` under `reducedMotion`).
2. **`sonic-cone.wgsl`:**
   - Added `SC_MAX_HDR = 2.8` and Metal-3-`-ffast-math`-safe ordered-comparison `f32` hue-preserving `clampSonicConeHdr(rgb, SC_MAX_HDR)` across both afterburner shock-diamond and Prandtl-Glauert vapor-cone fragment outputs (zero self-equality checks).
   - Added ordered `>= 0.0` + finite upper clamps on `in.viewDotN`, `dIntensity`, `vIntensity`, `boost`, and `sc.tint.rgb` before `scf16`/`scvec3` casts.
3. **`pass.ts`:**
   - Exported prebuilt `CRAFT_SONIC_CONE_SHADER_F16_WGSL` and added generation-guarded `shader-f16 -> f32` pipeline compile fallback in `init()`.
   - Fixed standalone render passes missing `applySharedColorViewport(...)` under HiFi dynamic resolution.
   - Fixed coalescing to accept `shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth)` BEFORE requiring standalone `ctx.colorView`/`ctx.depthView`/`ctx.encoder`/`beginRenderPass`.
   - Switched uniform deduplication to bit-exact `Uint32Array` comparisons (`#uniformBits`/`#uploadedUniformBits` + `#hasUploadedUniforms`), moved `this.#layout` validation before `writeBuffer`, and exposed `lastUsedF16` and `lastUploadedBytes` (reset cleanly in `init()` and `destroy()`).

## Verification
- `./node_modules/.bin/biome check packages/render/src/craft-sonic-cone/`: 5 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/render --project node src/craft-sonic-cone/pass.test.ts src/frame/passes.test.ts`: 2/2 files, 8/8 PASS (`937 ms`, `packUniforms(64f): norm=0.0676 ms` vs `0.20 ms` real budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/craft-sonic-cone/pass.browser.test.ts` (real Apple Metal 3): 1/1 file, 2/2 PASS (`107 ms`, `1920x1080 f16=true software=false p50=0.5674 ms p95=0.5707 ms` vs `0.8 ms` cap, `0` GPU validation errors, `lastUploadedBytes === 0`, `lastUsedF16 === true`)

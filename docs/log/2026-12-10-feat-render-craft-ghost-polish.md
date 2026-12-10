# 2026-12-10 — Craft Ghost Polish (`?flags=craft-ghost`, order 334)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-craft-ghost-polish`
- **Scope:** `packages/render/src/craft-ghost/{trail.ts,ghost.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log.

## What Changed
1. **`trail.ts`:**
   - Exported `CRAFT_GHOST_MAX_HDR = 2.6` (matching `GG_MAX_HDR` in `ghost.wgsl`) and overflow-safe `safeGhostDeltaS(from, to, circM)` (exact `deltaPosS` fast-path on canonical quantised rings + modular `TILE_BASE_M` fallback on non-quantised cylinder circumferences & extreme `ts0 = 1e305`).
   - Froze `outUniforms[3]` (`animTime`) to `0` under `reducedMotion` (`floorMod(safeTime, 3_600)` otherwise) so steady-state `reducedMotion` frames achieve `0`-byte uniform deduplication.
2. **`ghost.wgsl`:**
   - Added dual `shader-f16`/`f32` (`gg_f`/`gg_vec3`) shading aliases, ordered `>= 0.0` clamps on `frag.distFade`/`frag.ageBoost` before `gg_f` casts, and Metal-3-`-ffast-math`-safe ordered-comparison `f32` hue-preserving `clampGhostHdr(rgb, GG_MAX_HDR)` (`GG_MAX_HDR = 2.6`, zero self-equality checks).
3. **`pass.ts`:**
   - Replaced all bare `GPUShaderStage.*`/`GPUBufferUsage.*` globals with spec-exact numeric bitflag constants so headless `init()` runs with zero WebGPU globals.
   - Exported `buildCraftGhostShaderWgsl(useF16)` & `CRAFT_GHOST_SHADER_F16_WGSL`, added generation-guarded `shader-f16 -> f32` pipeline compile fallback + post-`createBuffer` `#initToken` guard, and exposed `usingF16`, `lastUsedF16`, and `lastUploadedBytes` (reset cleanly in `init()`/`destroy()`/`encode()`).
   - Resolved coalesced `shared && sharedPipe` + standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass` + `this.#layout` checks BEFORE packing or `writeBuffer` (allowing encoder-less coalesced draws).
   - Added zero-alloc bit-exact `Uint32Array` uniform upload deduplication (`lastUploadedBytes === 0` steady-state under `reducedMotion`).

## Verification
- `./node_modules/.bin/biome check packages/render/src/craft-ghost/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/render --project node src/craft-ghost/pass.test.ts src/frame/passes.test.ts`: 2/2 files, 5/5 PASS (`1.29 s`)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/craft-ghost/pass.browser.test.ts` (real Apple Metal 3): 1/1 file, 1/1 PASS (`188 ms`, `0` GPU validation errors, `GG_HW_DEPTH=1` parity `<= 2`, `lastUploadedBytes === 0`, `lastUsedF16 === usingF16`)

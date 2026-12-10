# Session Log — 2026-12-09 — Fix #3191 (`caldera-glow`, `langmuir-foam`, `ocean-albatross`, `tangent-halo`, `snow-squalls`)

- **Tool / Model:** Antigravity (`antigravity gemini-flash-next`, `@render-terrain`)
- **Branch:** `antigravity/fix-3191-caldera-langmuir-albatross-tangent-snow` (from `origin/main` `9e86427111a8b10fa8935493a05b2d1e859dced5`)
- **Issue:** Closes #3191 (fixes #3118, #3120, #3123, #3128, #3138)

## Changes Implemented

1. **`caldera-glow` (#3118):**
   - Removed `lastEncodeCpuMs` and all `performance.now()` calls from `CalderaGlowPass.encode()` (`packages/render/src/caldera-glow/pass.ts`).
   - Upgraded coalesced `applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height)` to 5 arguments and added 5-argument `applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height)` inside standalone `beginRenderPass` with nested `try { rp?.end(); } finally { ... }` attachment clearing.
   - Wrapped unbounded `drift * pulseHz` cycles in `f32` via `fract(...) * CG_TWO_PI` before `cgf16` quantization in `packages/render/src/caldera-glow/caldera-glow.wgsl` (including `@location(2) @interpolate(flat) shimmerPhase: cgf16` so fragment shimmer keeps exact `0` freeze under `reducedMotion` and full `f16` precision at large `timeS`).
   - Added standalone `640x360` dynamic-resolution viewport assertion in `packages/render/src/caldera-glow/pass.test.ts` and migrated `packages/render/src/caldera-glow/pass.browser.test.ts` to `@arcward/perfkit` `measureBudget`.

2. **`langmuir-foam` (#3120):**
   - Eliminated per-frame heap allocations in `LangmuirFoamCellCache.sync()` and `packLangmuirFoamInto()` by reusing preallocated `syncStats` and `result` objects on `LangmuirFoamCellCache` (`packages/render/src/langmuir-foam/placement.ts`).
   - Cleared `#colorAttachment.view` and `#depthAttachment.view` in `LangmuirFoamPass.destroy()` (`packages/render/src/langmuir-foam/pass.ts`).
   - Scrubbed `#8544` IP comments in `packages/render/src/langmuir-foam/pass.browser.test.ts` and added result reuse + standalone `640x360` dynamic-resolution viewport assertions in `packages/render/src/langmuir-foam/pass.test.ts`.

3. **`ocean-albatross` (#3123):**
   - Removed per-frame `ringCacheKey()` string/array allocations and per-call return object allocations in `packages/render/src/ocean-albatross/placement.ts`, replacing them with separate scalar ring fingerprint fields (`cache*` and `cacheGround*`) and preallocated `scratch.result` on `OceanAlbatrossScratch`.
   - Scrubbed `#8544` IP terms (`open-ring` comment and removed an unused external-IP generator ID).
   - Preallocated `#colorAttachment`, `#depthAttachment`, and `#passDesc` in `OceanAlbatrossPass` (`packages/render/src/ocean-albatross/pass.ts`), added `!ctx?.view || !ctx.colorView || !ctx.depthView || !ctx.frameUniforms || !ctx.encoder` guard, required `shared?.encoder && shared.hasDepth`, added 5-arg `applySharedColorViewport` inside standalone nested `try/finally`, and cleared cached views/ring in `destroy()`.
   - Added result-object reuse and standalone `640x360` dynamic-resolution viewport assertions in `packages/render/src/ocean-albatross/pass.test.ts`.

4. **`tangent-halo` (#3128):**
   - Scrubbed `#8544` IP comments (`Open rings`) in `packages/render/src/tangent-halo/tangent-halo.wgsl` and `packages/render/src/tangent-halo/pass.ts`.
   - Removed `makeSkyCameraSetup()` heap allocation in `packages/render/src/tangent-halo/model.ts` in favor of inline scalar cylinder math and preallocated `scratch.result` reuse across all return paths.
   - Removed `lastEncodeCpuMs` and `performance.now()` calls from `TangentHaloPass.encode()`, added `!ctx.frameUniforms` guard, upgraded coalesced & standalone `beginRenderPass` to 5-arg `applySharedColorViewport`, and wrapped `rp?.end()` in nested `try/finally` (`packages/render/src/tangent-halo/pass.ts`).
   - Added result reuse and standalone `640x360` dynamic-resolution viewport/scissor assertions in `packages/render/src/tangent-halo/pass.test.ts` and migrated `packages/render/src/tangent-halo/pass.browser.test.ts` to `@arcward/perfkit` `measureBudget`.

5. **`snow-squalls` (#3138):**
   - Removed `lastEncodeCpuMs` and `performance.now()` calls from `SnowSquallsPass.encode()`, upgraded coalesced `applySharedColorViewport` to 5 arguments, and added 5-arg `applySharedColorViewport` inside standalone `beginRenderPass` nested `try/finally` (`packages/render/src/snow-squalls/pass.ts`).
   - Wrapped unbounded `drift * fallSpeed` harmonics (`* 4.0`, `* 3.2`, `* 22.0`, `* 37.0`) modulo `SQ_TWO_PI` in `f32` via `@location(2) @interpolate(flat) fallPhases: sqvec4` before `sqf16` packing in `packages/render/src/snow-squalls/snow-squalls.wgsl`.
   - Added standalone `640x360` dynamic-resolution viewport assertion in `packages/render/src/snow-squalls/pass.test.ts` and migrated `packages/render/src/snow-squalls/pass.browser.test.ts` to `@arcward/perfkit` `measureBudget`.

## Verification

- `./node_modules/.bin/biome check --write` on all 5 folders: PASS (`21` files checked, `0` errors).
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors).
- `./node_modules/.bin/vitest run --root packages/render --project node src/caldera-glow/ src/langmuir-foam/ src/ocean-albatross/ src/tangent-halo/ src/snow-squalls/`: `5/5` files (`26/26` tests) PASS:
  - `caldera-glow`: warm `packCalderaGlowInto = 0.0021 ms/frame`
  - `langmuir-foam`: warm `packLangmuirFoamInto = 0.0200 ms/frame`
  - `ocean-albatross`: warm `packOceanAlbatrossInto = 0.0235 ms` raw (`0.0235 ms` norm)
  - `tangent-halo`: `packTangentHaloInto normalised = 12375.0 ns/frame (0.01238 ms)`
  - `snow-squalls`: warm `packSnowSquallsInto = 0.0032 ms/frame`
- Real Apple Metal 3 `chromium-isolated --no-file-parallelism` (`6/6` files, `14/14` tests PASS in `2.92s`, `f16=true, sw=false`, `0` GPU validation errors):
  - `src/caldera-glow/pass.browser.test.ts` (`3/3` in `350ms`): `vents=64, cacheHit=true, probes=0, raw=0.0291 ms/frame, normalised=0.0291 ms/frame`
  - `src/langmuir-foam/pass.browser.test.ts` (`2/2` in `80ms`): `drawn=96, p50=0.1449 ms, p95=0.1657 ms (n=6)`
  - `src/ocean-albatross/pass.browser.test.ts` (`3/3` in `109ms`): `drawn=80, p50=0.0917 ms, p95=0.1063 ms (n=16)`
  - `src/tangent-halo/pass.browser.test.ts` (`2/2` in `255ms`): `raw=0.0219 ms/frame, normalised=0.0219 ms/frame`
  - `src/snow-squalls/pass.browser.test.ts` (`3/3` in `289ms`): `squalls=64, cacheHit=true, probes=0, raw=0.0328 ms/frame, normalised=0.0328 ms/frame`
  - `src/wgsl/wgsl-compile.browser.test.ts` (`1/1` in `40ms`)
- `node tools/check/src/cli.ts`: `16/16` checks PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- `(cd apps/web && ../../node_modules/.bin/vite build)`: PASS (`1863` modules built).
- `#8544` IP scan across all 5 pass directories and diff: `0` hits.

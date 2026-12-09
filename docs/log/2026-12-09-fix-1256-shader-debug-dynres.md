# 2026-12-09 — Fix `shader-debug` TAA dynamic-resolution alignment & pass cleanup (`#1256`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@scale-specs`)
- **Issue:** Closes `#1256`
- **Branch:** `antigravity/fix-1256-shader-debug-dynres`

## What changed

1. **`packages/render/src/shader-debug/common.wgsl`:** Updated `unprojectPixel(coord, dims, depth)` to derive `invDims = 1.0 / vec2<f32>(max(dims, vec2<i32>(1, 1)))` from the actual `depthTex` dimensions instead of `frame.viewport.zw`, and passed `dims` through `reconstructSurfaceNormal`.
2. **`packages/render/src/shader-debug/shader-debug.wgsl`:** Replaced `frame.viewport.xy` / `frame.viewport.z` with `dims = max(vec2<i32>(textureDimensions(depthTex, 0)), vec2<i32>(1, 1))`, driving `loadDepthChecked`, `evalDistanceContours`, and split-mode `u` / `dividerPx` (`fragPos.x / f32(dims.x)` and `abs(fragPos.x - splitX * f32(dims.x))`) so M1.5 TAA dynamic resolution (`internalSize < viewport`) keeps the split divider, depth bounds, normals, and distance contours aligned.
3. **`packages/render/src/shader-debug/probe.wgsl`:** Replaced `frame.viewport.xy` with `dims = max(vec2<i32>(textureDimensions(depthTex, 0)), vec2<i32>(1, 1))` and passed `dims` to `unprojectPixel`, preventing out-of-bounds sky (`depth = 0`) readbacks when probing `(normX, normY)` beyond `internalSize / viewport`.
4. **`packages/render/src/shader-debug/{pass.ts,probe.ts}`:** Wrapped `beginRenderPass` and `beginComputePass` draw/dispatch scopes in `try/finally` and cleared `this.#color.view` in `finally` to prevent dangling `GPUTextureView` references across resize or pass throws.
5. **`packages/render/src/shader-debug/{pass.test.ts,pass.browser.test.ts}`:** Added static WGSL regression checks (forbidding `frame.viewport` in shader bodies), `try/finally` cleanup unit tests, and a real Chromium WebGPU `2×` dynamic-resolution (`64×36` internal targets with `128×72` `frame.viewport`) regression test verifying centered split divider, reconstructed `(0, 0, +1)` datum normal, and bottom-right `(0.75, 0.85)` compute probe.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS (`379` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run src/shader-debug/pass.test.ts`: **1/1 file, 9/9 tests PASS**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shader-debug/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`292 ms`, Apple Metal 3 WebGPU, `0` validation errors)

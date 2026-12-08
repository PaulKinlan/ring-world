# 2026-12-08 — `perf-736-micro-life-metal3` (`Refs #736`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/perf-736-micro-life-metal3`
- **Issue:** `Refs #736` (`gpu.micro-life` slice in `packages/render/src/micro-life/**`)

## Root Cause (Measured on Real Apple Metal 3)

Diagnostic A/B benchmarking on Apple Metal 3 (`Chrome 159.0.8154.6`, headless hardware WebGPU, `apple · metal-3`, `--enable-dawn-features=disable_timestamp_query_quantization`) showed that even with `rp.draw(0, 0)` (zero vertices, zero fragments), `MicroLifePass` still cost **`1.376 / 2.412 ms`** (`p50 / p95`) in the full 12-flag M1.5 `hifi` + M2 stack (`ref-high-day`, `high`).

Two factors drove the `1.816 / 2.415 ms` baseline:
1. **Full-screen `depth32float` TBDR attachment load & resource transition:** `MicroLifePass` ran immediately after `CloudsPass` (which reads `sceneDepth` as a `TEXTURE_BINDING`), and attached `ctx.depthView` as `depthStencilAttachment: { depthReadOnly: true }`, forcing Metal 3 to transition and load the entire `depth32float` target into tile memory even though billboards cover < 1% of the viewport.
2. **Vertex & fragment shader overhead:** 6-vertex `triangle-list` quads (50% more VS invocations than `triangle-strip`), hashing/trig computed before inactive-population early exit or frustum culling, `discard` in the fragment shader despite additive blending (`one + one`), two `exp()` transcendental calls per fragment, and per-frame `GPURenderPassDescriptor` heap allocations.

## Changes (`packages/render/src/micro-life/**`)

1. **`pass.ts`:**
   - Removed `depthStencilAttachment` from `beginRenderPass` and `depthStencil` from the render pipeline; bound `ctx.depthView` as `texture_depth_2d` (`binding: 2`, `VERTEX | FRAGMENT`) and invalidated/rebuilt `#bindGroup` when `ctx.depthView` changes (e.g., viewport resize).
   - Switched primitive topology from `triangle-list` (`draw(6, instances)`) to `triangle-strip` (`draw(4, instances)`).
   - Pre-allocated `#colorAttachment` and `#passDesc` to eliminate per-frame JS allocations, clearing `#colorAttachment.view` and `#boundDepthView` in `destroy()`.
2. **`micro-life.wgsl`:**
   - Reordered `kindSel` check before the 6 remaining `mlHash` calls so inactive populations (e.g. fireflies in daylight) early-exit immediately.
   - Added frustum culling (`abs(centerNdc) > 1.25`) and on-screen coarse center depth-culling (`textureLoad(depthTex, centerPx, 0)`) in `vs` before color/rotation expansion, while keeping exact per-pixel reversed-Z depth testing in `fs`.
   - Replaced `pow(dot, 4.0)` with squaring, skipped `cos`/`sin` rotation for spherical particles (`shape <= 0.5`), marked `shape` as `@interpolate(flat)`, removed `discard` (returning `vec4(0.0)` with additive blend), and replaced both `exp()` fragment calls with closely matched polynomial powers (`(1 - r2)^5`, `(1 - r2)^4`, `(1 - r2)^14`).
3. **`pass.test.ts`:**
   - Added assertions verifying `depthStencilAttachment` is omitted, `draw(4, 384)` is issued, and `depthView` replacement rebuilds the bind group cleanly.

## Real Apple Metal 3 Measurements

Measured with `tools/bench` (`runBenchmarks`, `ref-high-day` & `ref-long-dusk`, `1280×720`, `Chrome 159.0.8154.6`, `apple · metal-3`, `disable_timestamp_query_quantization`, `0` console/page/WebGPU errors):

| Scene / Stack | Before (`origin/main` `0bc0a29`) `p50 / p95` | After `p50 / p95` | Delta (`p50` / `p95`) |
| --- | ---: | ---: | ---: |
| `stack-high-day` (12-flag `hifi` + M2, `high`) | `1.816 / 2.415 ms` | **`0.433 / 1.018 ms`** | **`-76.2%` / `-57.8%`** |
| `stack-low-day` (12-flag `hifi` + M2, `low`) | `0.587 / 1.226 ms` | **`0.148 / 0.486 ms`** | **`-74.8%` / `-60.4%`** |
| `solo-high-day` (`?flags=micro-life`, `high`) | `0.797 / 0.919 ms` | **`0.029 / 0.083 ms`** | **`-96.4%` / `-91.0%`** |
| `solo-high-dusk` (`?flags=micro-life`, `high`, fireflies) | `0.448 / 2.412 ms` | **`0.044 / 0.826 ms`** | **`-90.2%` / `-65.8%`** |

*(Empty-pass diagnostic with `draw(0, 0)` and the original `depthReadOnly: true` attachment measured `1.376 / 2.412 ms` on `stack-high-day`.)*

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`310` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/micro-life/`: PASS (`2/2` files, `6/6` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/micro-life/pass.browser.test.ts`: PASS (`1/1` file, `2/2` WebGPU tests; warm frame CPU median `0.050 ms`, reversed-Z near occlusion `sumRgb === 0`)

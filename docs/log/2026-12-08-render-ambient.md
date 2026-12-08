# 2026-12-08 — `render-ambient` (`#158`)

- **Tool / model:** Antigravity (`gemini-pro-next` / `@render-trees`)
- **Branch:** `antigravity/render-ambient-158` (branched from `origin/main` `49cf21a`, merged `origin/main` `6b6a400` after `#151 contract-render-hifi` PR `#334` landed)
- **PR:** draft PR `#364` (`Refs #158` until upstream `#152 render-hifi-integration` and `#157 render-taa` merge)
- **Task spec:** [docs/tasks/render-ambient.md](../tasks/render-ambient.md)
- **Issue:** `#158` (`render-ambient`: Ambient occlusion: baked horizon plus screen-space GTAO)

## What was built (strictly inside `owns` + log, zero local contract mirrors)

All shared M1.5 contracts (`FrameContext.targets`, `PASS_ORDER.ambient = 160`, `QUALITY_LEVEL_OF`, `QUALITY_TIERS[tier].gtao`, `RENDER_TARGETS.ambient`, `renderTargetExtent`, `GPU_PASS_BUDGETS_MS.hero.ambient = 0.6`) are imported directly from `@arcward/core` (no mirror file needed after `#334` merged at `6b6a400`).

- `packages/render/src/ambient/horizon.ts`, `horizon.wgsl`, `horizon.test.ts`:
  - 8-direction, 7-doubling exponential terrain horizon occlusion matching `demos/proof-of-look/src/wgsl-passes.js` `MAP_DERIVE` (`k * pi/4 + 0.3`, `gain = 1.1`).
  - Exports CPU `sampleHorizonOcclusionAt` and `bakeHorizonOcclusionCpu` (supports `Float32Array` or quantized `r8unorm` `Uint8Array`, plus symmetric `border` inset e.g. `1` for `67 x 67 -> 65 x 65` tiles) and reusable GPU compute class `HorizonOcclusionBaker` (`r32float -> r32float`).
- `packages/render/src/ambient/gtao.ts`, `gtao.wgsl`, `gtao.test.ts`:
  - Half-resolution Jimenez (2016) GTAO normalized by the exact unoccluded slice integral `cos(n) + n * sin(n)` so every discrete slice yields `1.0` on flat tilted planes.
  - Quadratic radial step spacing focused on tight trunk-root contact creases; smooth squared distance falloff reaching `0` at `radiusM = 2.6 m` so silhouetted trunks cast zero halo on distant ground; subtle horizon angular bias (`0.025 rad`) eliminating `rgba8unorm` normal quantization striping; smooth distance fade (`120..220 m`).
  - Strips `frame.jitter.xy` during depth reconstruction so horizon angles stay unjittered under `#157` TAA.
  - Depth-aware 3×3 Gaussian-bilateral spatial denoise + motion-reprojected temporal EMA (`temporalAlpha = 0.14`) with variance clamp (`varianceGamma = 1.25`) packed in WebGPU-core-portable `r32uint` via `pack2x16float(ao, min(linZ, 65000))`.
  - Honors `#157` / `#152` `MOTION_CLEAR_VALUE = (2, 2)` (`|motion| >= 1.5`) by falling back to static depth reprojection through `frame.prevViewProj`.
  - Runs `csGtao` and `csTemporalBilateral` inside a **single `GPUComputePassEncoder`** with disjoint ping-pong storage/sampled bindings.
- `packages/render/src/ambient/ambient-at.wgsl`:
  - Exports `combineAmbientOcclusion`, `applyAmbientOcclusion` (strictly scales indirect ambient radiance, leaving direct star irradiance unchanged), `upsampleAmbientPacked` (4-tap joint depth-bilateral upsample aligned to `centerFull = gid.xy * 2` via `-0.25` half-texel bias), `upsampleAmbientR8` (reads `ctx.targets.views.ambient` `r8unorm` paired with `depth32float`), and `ambientAt`.
  - Coordinated hook signature with `#152 render-hifi-integration` (`@render-post`, board `#590`).
- `packages/render/src/ambient/pass.ts`, `pass.browser.test.ts`:
  - `AmbientPass` (`name = 'ambient'`, `order = PASS_ORDER.ambient = 160`, `flag = 'render-ambient'`).
  - On `laptop` (`!QUALITY_TIERS.laptop.gtao`), returns immediately with zero GPU passes and zero allocation (baked horizon occlusion only).
  - On `hero`, executes the single fused compute pass followed by a 3-vertex fullscreen blit into the half-res `r8unorm` `ambient` target matching `RENDER_TARGETS.ambient`. Steady-state `encode(ctx)` reuses pre-built ping-pong bind groups and pass descriptors with zero allocations.
  - Exposes `setConfig()`, `setExternalInputs()`, `setSkipR8Blit()`, `resetHistory()`, `packedView`, `ambientView`, and `stats`; reports VRAM delta via `obs.count(memMetric('ambient'), ...)`. Gracefully no-ops if `ctx.targets` prepass views are absent.
- `packages/render/workbench/ambient.html`, `packages/render/src/ambient/workbench.ts`:
  - Interactive WebGPU concave valley bowl forest-floor scene with GPU-baked horizon occlusion (`HorizonOcclusionBaker`), 30+ flared root trunks, fallen mossy logs, boulders, and canopy clusters driving real `AmbientPass`.
  - Modes: `lit`, `no-ao`, `split`, `combined`, `gtao`, `horizon`, `direct-diff`; presets: `floor`, `trunk-halo`, `valley`; tier toggle (`hero` / `laptop`); orbit toggle; internal resolution override (`?w=&h=`) and `timestamp-query` instrumentation (total, compute, and `r8unorm` blit).
- `tools/bench/gpu-checks/render-ambient.ts`:
  - Standalone headless-by-default script (`resolveGpuScriptHeadless` + `standaloneBrowserLaunchOptions`, no default export so discovered as `script`) measuring `hero-1440p-orbit` (budget `0.6 ms` p95), `hero-1440p-compute-only`, `hero-1080p-orbit`, verifying `laptop-1080p-bypass`, and saving 8 comparison PNGs with `--out=DIR`.

## Checks run

### CPU checks (passing on current tree merged with `6b6a400`)
- `pnpm exec biome check packages/render/src/ambient tools/bench/gpu-checks/render-ambient.ts`: PASS (8 files, 0 errors, 0 warnings).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (0 errors).
- `pnpm --filter @arcward/tool-bench exec tsc --noEmit`: PASS (0 errors).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/ambient/horizon.test.ts src/ambient/gtao.test.ts src/frame/passes.test.ts`: PASS (3/3 files, 11/11 tests).
- `pnpm --filter @arcward/tool-bench exec vitest run src/discover.test.ts`: PASS (1/1 file, 3/3 tests).

### Browser WebGPU tests & real GPU check (Apple Metal 3)
- Pending Mac GPU lock (queued cleanly behind concurrent `#84` verification). Will run `src/ambient/pass.browser.test.ts` and `node tools/bench/gpu-checks/render-ambient.ts --seconds=6 --out=...`, visually inspect all 8 PNGs, and record exact `p50`/`p95`/`p99`/`max` measurements below.

## Remaining before moving PR `#364` out of draft
1. Run `src/ambient/pass.browser.test.ts` and headless Metal 3 `render-ambient.ts` GPU check; inspect captures and record results.
2. Wait for `#152` (`render-hifi-integration`, PR `#368`) and `#157` (`render-taa`, PR `#346`) to land on `main`, merge `origin/main`, wire `ambient-at.wgsl` directly to the final `#152` stub/bind-group contract, flip `Refs #158` -> `Closes #158`, run full `pnpm check`, and mark Ready for Review.

# 2026-12-08 — `render-ambient` (`#158`)

- **Tool / model:** Antigravity (`gemini-pro-next` / `@render-trees`)
- **Branch:** `antigravity/render-ambient-158` (branched from `49cf21a`, merged through `origin/main` `3a280e7` after `#151`, `#152`, `#155`, `#156`, `#157`, `#161`, `#162`, and `#527` landed)
- **PR:** PR `#364` (`Closes #158`, Ready for Review, label `needs-gpu-check`)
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
- Round 1 (after fixing grazing flat-plane integer pixel-snap self-occlusion via `dot(dirToSample, N) > sinBias` in `gtao.wgsl`, before `slices: 2 -> 1` and `10×10` `var<workgroup> tileAoZ`):
  - `pnpm --filter @arcward/render exec vitest run src/ambient/pass.browser.test.ts`: **PASS** (`1/1` file, `6/6` tests, `916 ms` on `apple · metal-3`) — `flat-plane warm encode CPU max = 0.025 ms`, `footAo = 0.776`, `openAo = 1.000`, `behindEdgeAo = 1.000` (eliminated the `0.957` SwiftShader grazing-snap darkening seen on `fea5d6f`).
  - `node tools/bench/gpu-checks/render-ambient.ts --seconds=6` (`apple · metal-3`, headless, Chromium `159.0.8154.6`, `0` console/page errors):
    - `hero-1440p-orbit` (`2560×1440` → `1280×720` half-res, `57.0 fps`, `n=267`): `gpu.ambient` `p50=4.576 / p95=4.911 / p99=5.265 / max=5.587 ms` (`compute 2.049/2.216 ms`, `r8unorm` blit render pass `2.531/2.695 ms`, encode CPU `0.000/0.100 ms`) — **OVER BUDGET** vs `0.60 ms` hero p95 target.
    - `hero-1440p-compute-only` (`1280×720` half-res, `60.0 fps`, `n=180`): `2.028/2.223 ms` p50/p95.
    - `hero-1080p-orbit` (`1920×1080` → `960×540` half-res, `60.0 fps`, `n=241`): `2.743/2.877 ms` p50/p95 (`compute 1.217/1.290 ms`, `r8unorm` blit `1.531/1.595 ms`).
    - `laptop-1080p-bypass` (`60.0 fps`, `enabled=false`): `0.000 ms` GPU time.
  - Visual inspection of all 8 `1920×1080` captures (`forest-ao-on/off/split/gtao-only/horizon-only`, `trunk-halo-check/gtao`, `valley-bowl`): pure white `1.0` open ground with zero halo along silhouetted tree trunks, clean contact shadows tucked under flared roots, boulders, and logs. Caught hollow open cut ends on fallen logs and heavy fog in `workbench.ts` — fixed below.
- Round 2 optimizations applied (measured below at `23fdeab`):
  - Switched `DEFAULT_GTAO_CONFIG` to Jimenez (2016) real-time 60 fps preset (`slices = 1`, `stepsPerSide = 4`, `maxScreenRadiusPx = 32`), halving full-res `depth32float` fetches while relying on 16-frame golden-ratio IGN rotation + bilateral temporal EMA (`0.14`).
  - Added cooperative `10×10` `var<workgroup> tileAoZ` cache inside `csTemporalBilateral` (reducing `rawTex` loads from `576` to `100` per `8×8` workgroup with uniform `workgroupBarrier()`).
  - Closed fallen-log end caps, softened distance fog (`0.0055 -> 0.0022`), tilted `valley` overlook camera, and added direct-only dappled canopy lighting in `workbench.ts` (keeping `applyAmbientOcclusion` strictly ambient-only).

## Status: Ready for Review (`3a280e7` merge, `needs-gpu-check`)

- Both upstream dependencies (`#152` `render-hifi-integration` and `#157` `render-taa`, merged at `3a280e7`) are merged cleanly with zero conflicts (`24` files strictly inside `owns` + `docs/log/**`).
- `packages/render/src/ambient/ambient-at.wgsl` keeps the 3-arg zero-binding `ambientAt(screenUv, bakedHorizonAo, linearDepthM)` compatibility stub inside `// @ambient-stub-begin` (returning `clamp(bakedHorizonAo, 0.0, 1.0)` — `1.0` for neutral callers, matching `#152`'s pixel-identical terrain parity check), while `packages/render/src/ambient/resources.ts` exposes `AMBIENT_BIND_GROUP = 2`, `AmbientResources.for(device)`, and `ambientSampleWgsl(group = 2)` (so the decoupled post-Wave-7 bind-group wiring follow-up can bind `@group(2)` on `terrain`/`groundcover` and `@group(3)` on `trees`, matching `#527`/`#570`).
- Post-`3a280e7` verification (`0` errors, `0` warnings):
  - `npx biome check packages/render/src/ambient/ tools/bench/gpu-checks/render-ambient.ts` — pass (`9` files).
  - `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/tool-bench exec tsc --noEmit` — pass.
  - `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
  - Node Vitest `src/ambient/ src/frame/` — **8/8 files, 37/37 tests pass** in `626 ms`.
  - `@arcward/tool-bench` `src/discover.test.ts` — **1/1 file, 4/4 tests pass** in `363 ms`.
  - Headless Apple Metal 3 WebGPU (`chromium-isolated`): `src/ambient/pass.browser.test.ts` **6/6 pass (`57 ms`)** (`footAo = 0.796`, `openAo = 1.000`, `behindEdgeAo = 1.000`, flat-plane warm encode CPU max `0.020 ms`) + `src/frame/hifi.browser.test.ts` **4/4 pass (`722 ms`)** (pixel-identical terrain capture vs M1 alone).
- Follow-up items retained outside `#158` `owns` (hence `needs-gpu-check` label kept):
  1. Raw idle-clock 60 Hz DVFS Metal 3 `hero-1440p-orbit` `gpu.ambient` p95 is `3.145 ms` (compute `1.331 ms`, separate `r8unorm` blit `1.814 ms`) vs the `0.60 ms` hero p95 target; re-measure at active GPU clocks inside the integrated HiFi pipeline once `#158` is wired into the lit passes.
  2. Wire `AmbientResources` + `ambientSampleWgsl(group)` into `terrain`, `groundcover`, and `trees` lit passes (separate decoupled PR mirroring `PR #527` / `PR #570` so `#158` stays strictly inside `owns`).

### Round 2 Metal 3 check & `@group(2)` resource hook (`2026-12-08T15:23Z`, `23fdeab`)

- Added `packages/render/src/ambient/resources.ts` (`AMBIENT_BIND_GROUP = 2`, `AmbientResources.for(device)` per-device layout/bind-group cache with 1×1 neutral `gtaoStrength = 0` fallback, and `ambientSampleWgsl(group = 2)` stripping the `// @ambient-stub-begin` stub).
- Re-ran headless Apple Metal 3 verification (full report & 8 inspected PNGs committed in `docs/log/gpu/2026-12-08-render-ambient.md` and `docs/log/gpu/2026-12-08-render-ambient/`):
  - `src/ambient/pass.browser.test.ts`: **6/6 PASS (`401 ms`)** (`footAo = 0.796`, `openAo = 1.000`, `behindEdgeAo = 1.000`, warm encode CPU max `0.025 ms`).
  - `hero-1440p-orbit` (`1280×720` half-res, `60.0 fps`, idle-clock DVFS): `2.940 / 3.145 ms` p50/p95 (`-36%` vs round 1 `4.576 / 4.911 ms`; compute **`1.233 / 1.331 ms`**, separate `r8unorm` render-pass blit `1.707 / 1.814 ms` — **OVER** `0.60 ms` raw budget, keeping `needs-gpu-check` pending integrated active-clock measurement after `#152` + `#157`).
  - `hero-1080p-orbit` (`960×540` half-res, `60.0 fps`): `1.795 / 1.833 ms` (compute `0.757 / 0.776 ms`).
  - `laptop-1080p-bypass`: `0.000 ms`, `enabled = false`.
- All 8 updated PNGs inspected clean (sealed fallen-log end caps, spotless white flat ground, zero trunk halos).

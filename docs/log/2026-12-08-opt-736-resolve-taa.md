# Session log: optimize `gpu.resolve` (`resolve-taa`) on Apple Metal 3 (`Refs #736`)

- **Tool / model:** Antigravity (`render-taa` swarm agent)
- **Date:** 2026-12-08
- **Issue:** #736 (`gpu.resolve` slice — `packages/render/src/resolve/**` only)
- **Branch:** `antigravity/opt-736-resolve-taa` (merged `origin/main@a39367a`)

## What was slow and what changed

In `packages/render/src/resolve/resolve.wgsl`, `fsResolve` ran per-output-pixel with:
1. `9x` `textureLoad(sceneColor)` + `9x` `toWork()` + `5x` `textureLoad(sceneDepth)` independently for every output pixel, even when `0.6x–1.0x` scale causes neighboring output pixels to read the same shared `3x3` input footprint (`~7x–16x` redundant loads and tone/YCoCg conversions), plus fullscreen render-pass attachment overhead.
2. `5x` `textureSampleLevel(historyTex, linearClamp, ...)` cubic taps on every reprojected pixel (`DistPx >= 0.01`) regardless of whether the `3x3` clamp box `[boxLo, boxHi]` was already flat, plus unconditional `textureLoad(motionTex)` even when no motion target exists and an extra `textureSampleLevel(sceneColor)` fallback on soft-blended moving pixels.

Changes (strictly inside `packages/render/src/resolve/` + this log, preserving the fragment `fsResolve`/`fsUpscale` fallback for render-only/mock/supersampling contexts):
- **`resolve-compute.wgsl` (`csResolve`, `csUpscale`):** `@compute @workgroup_size(16, 8, 1)` fast path writing directly to `historyOut` (`texture_storage_2d<rgba16float, write>`) when `historyWriteTexture` exposes `STORAGE_BINDING` (`0x08`) and `internal <= output`.
  - Cooperatively caches the tile's shared `sceneColor` (pre-converted via hoisted `toWorkFast`) and `sceneDepth` into `var<workgroup> wgTile: array<vec4<f32>, 240>` using division-free 2D indexing with constant stride `20` (`3,840 B` shared memory), and computes `frame.prevViewProj * frame.invViewProj` once per workgroup in `wgReproj`.
  - Folds the `3x3` color neighborhood and `5`-tap `+` reversed-Z depth dilation from `wgTile` with low live register count, and computes bilinear `soft` fallback directly from `wgTile` when `alpha - fromSample > 0.001`.
- **`resolve.wgsl` (`resolvePrepare`, `resolveFinalize`, `resolveFinish`, `sampleHistory`, `toWorkFast`, `fromWork`):**
  - Fused `toWorkFast` / `fromWork` scalar reciprocal divisions and hoisted `invOutSize` / `invInSize`.
  - Shared `resolvePrepare` + `resolveFinalize` + `resolveFinish` between `fsResolve` and `csResolve` (zero duplicated math).
  - Skips `textureLoad(motionTex)` when `params.mode.y > 0.5`; skips history decode/clamp on camera cuts / off-screen (`weight == 0`); uses a 1-tap bilinear `historyTex` fetch when `max(spread) < max(0.025, 0.02 * centre.x)` (Keys cubic reproduces linear ramps identically and high-frequency ripples are bounded into `[boxLo, boxHi]` anyway); skips outer cubic negative-lobe fetches below `0.02` while renormalizing by `wsum`.
- **`pass.ts`:** Compiles `#csLayout` / `#csResolve` / `#csUpscale` when `createComputePipelineAsync` exists, dispatches `(ceil(outW / 16), ceil(outH / 8))` compute workgroups when `historyWriteTexture` supports `STORAGE_BINDING` and `ctx.width <= outW && ctx.height <= outH`, falls back cleanly to render pass `fsResolve`/`fsUpscale` otherwise, and caches both bind groups in the 2-slot LRU `#bound` (`0` steady-state allocations).
- **`harness.ts` & `workbench.ts`:** Adds `STORAGE_BINDING` + `historyWriteTexture` on `ResolveHarness`, and lets `PassTimer` intercept `beginComputePass` alongside `beginRenderPass`.
- **`pass.test.ts`:** Adds unit test verifying `RESOLVE_COMPUTE_WGSL`, steady-state compute bind-group caching (`bindGroups === 2`), `taa: false` -> `csUpscale`, and render fallback when `STORAGE_BINDING` is absent or `internal > output`.

## Measurements (Apple Metal 3, headless Chromium `159.0.8154.6`)

### 1. Integrated `ref-first-light` walk (`node tools/bench/gpu-checks/render-taa.ts --headless --seconds=2`, laptop tier `1920x1080`, `?flags=taa,render-hifi`)

| Metric | Baseline (`0bc0a29`) | After (`a39367a+`) | Delta |
| --- | ---: | ---: | --- |
| `gpu.resolve` p50 (budget `0.40 ms`) | `2.003 ms` | **`0.370 ms`** | **`-81.5%` (`5.4x` faster, PASS)** |
| `gpu.resolve` p95 | `2.489 ms` | **`0.747 ms`** | **`-70.0%`** |
| `gpu.resolve` max | `2.490 ms` | `1.223 ms` | `-50.9%` |

### 2. Full-stack `ref-high-day` 3 s walk (`?flags=render-hifi,atmo-hifi,taa,render-shadows,render-clouds,render-post,render-water,micro-life,sky-delighters,digging`, `1920x1080`, `errors: 0`; `render-ambient`/`render-reflections` omitted until pre-existing resize bug in `#720` lands)

| Quality | `#736` Baseline p50 / p95 | After p50 / p95 (`max`) | Delta |
| --- | ---: | ---: | --- |
| `high` | `1.76 / 3.39 ms` | **`0.679 / 0.804 ms` (`0.917 ms`)** | **`-61% p50`, `-76% p95` (`4.2x` faster)** |
| `low` | `1.48 / 1.70 ms` | **`0.579 / 1.157 ms` (`1.274 ms`)** | **`-61% p50`** |

(`high` `gpu.post` measured `0.588 / 0.639 ms` alongside `0.679 / 0.804 ms` `gpu.resolve`, `render.frame` `1.293 / 3.397 ms`.)

### 3. Workbench standalone `render-taa.ts --headless --seconds=2` (note: low-load standalone frames can hit Apple Metal DVFS clock variance across runs)

| Config | Baseline p50 / p95 | After p50 / p95 |
| --- | ---: | ---: |
| `laptop 1920x1080 / 1152x648 (60%)` | `1.914 / 2.270 ms` | `1.343 / 1.491 ms` |
| `laptop 1920x1080 / 1440x810 (75%)` | `2.104 / 2.368 ms` | `1.334 / 1.539 ms` |
| `hero 2560x1440 / 1920x1080 (75%)` | `3.659 / 3.775 ms` | `2.368 / 2.629 ms` |
| `hero 2560x1440 / 2560x1440 (100%)` | `1.945 / 4.468 ms` | `2.573 / 2.852 ms` (`p95 -36%`; `Scene+Resolve 5.86 -> 4.13 ms`) |

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/`: `2/2` files, `15/15` tests PASS (`pass.browser.test.ts` `13/13`: still `0.0155/0.0186/0.0242`, moving `0.92x/0.82x` vs ref, `star disc` `51.5`, `1` px over 50; `rebase.browser.test.ts` `2/2`).
- `pnpm check` (`node tools/check/src/cli.ts && turbo run typecheck lint test --affected`): `6/6` tasks PASS (`55.574 s`):
  - `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`
  - `biome check .`: `1242` files, `0` errors
  - `@arcward/render`: `typecheck`, `lint`, `test` (`119/119` files, `634/634` tests PASS)
  - `@arcward/web`: `typecheck`, `lint`, `test` (`47/47` files `282/282` + `15/15` files `84/84` tests PASS)
  - `@arcward/web build`: PASS (`394 ms`)

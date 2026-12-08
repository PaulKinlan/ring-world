# 2026-12-08 — render-hifi-integration (`#152`)

- **Agent:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/render-hifi-integration-152` (off green `6b6a400`, which includes merged `#151` / PR `#334` `contract-render-hifi`; zero contract mirrors; holding merge of newer `origin/main` commits until `main-red` `#387` closes)
- **PR:** `#368` (draft until `#84` `render-ground-cover` and `#85` `render-trees` merge so `trees/pass.ts` and `groundcover/pass.ts` can receive the same prepass + neutral hook wiring)
- **Spec:** `docs/tasks/render-hifi-integration.md`

## What changed (strictly inside `owns` + this log)

- **Shared M1.5 target allocator** — `packages/render/src/frame/hifi-targets.ts`: allocates every entry of `@arcward/core`'s `RENDER_TARGETS` once with its declared format and baseline-valid WebGPU usages (omitting `STORAGE_BINDING` on `rg16float` and `r8unorm`, enabling it on `rgba8unorm` and `rgba16float`). Skips and destroys scale-`0` targets per tier (`ambient` on `laptop`). Keeps double-buffered `output`-basis `history` textures intact across internal-resolution and quality changes without clearing; flips read (`views.history`) and write (`historyWrite`) on `swapHistory()`. Supports opt-in `depthCopy` via `targets.requestDepthCopy()` so `scene-copy` avoids allocating an unused `depth32float` target until a pass requests it.
- **Frame hook helpers & GPU frame-total bridge** — `packages/render/src/frame/hifi-hooks.ts`, `packages/render/src/frame/gpu-total.ts`:
  - `FrameHooks` contract harmonized with `#157` (`render-taa`, draft PR `#346`): `jitter(frameIndex, internalW, internalH, quality, out2)`, `internalScale(quality, rafDeltaMs)` (clamped to `[internalScaleMin, internalScaleMax]`), and `gpuSample(ms)`.
  - `GpuTotalTracker` computes allocation-free whole-frame GPU time deltas from `GpuTimer`'s existing per-segment `obs.hist(gpuPassMetric(name))` log histograms (~4% bucket-midpoint accuracy, mapping idle bucket `0` to `0 ms`) so `packages/render/src/device/gpu-timer.ts` (outside `owns`) stays untouched.
- **Temporal camera math & 528-byte uniforms** — `packages/render/src/frame/camera.ts`, `packages/render/src/frame/uniforms.ts`:
  - Added allocation-free float64 `applyJitter(src, jx, jy, out)` (`clip.xy += jitter.xy * clip.w`) and `buildPrevViewProj(prevUnjitteredVP, dx, dy, dz, out)`.
  - Extended `FrameUniformWriter` (keeping all M1 `UniformInputs` fields backward-compatible) to populate the 528-byte `FrameUniforms` block: jittered `viewProj`/`invViewProj`, unjittered `prevViewProj` folding float64 camera motion via `deltaAlong` across floating-origin rebases and the `s = 0` ring seam (resetting on ring change or single-frame jump `> TELEPORT_RESET_M = 100 m`), `jitter` `(now.xy, prev.xy)`, `internalSize`, `outputSize`, `exposure` `(now, prev, compensationStops, 0)`, `cloudShadow`, `wind`, and `artDials`.
- **Renderer frame loop** — `packages/render/src/frame/renderer.ts`, `packages/render/src/frame/targets.ts`:
  - Added `GPUTextureUsage.COPY_SRC` to `SceneTargets.color` and `SceneTargets.depth`.
  - Allocates `HifiTargets` lazily only when `?flags=render-hifi` or an M1.5 pass order (`150, 160, 270, 275, 280, 310, 800, 850`) is present (zero VRAM change for pure M1).
  - Polls `GpuTotalTracker` for `gpuSample(ms)`, resolves internal resolution via `frameHooks` only when a pass at `PASS_ORDER.resolve` (`800`) is active (or explicit `setFrameHooks()` override is attached), zeros jitter when `tier.taa === false`, triggers `pass.resetHistory?.()` on teleport/ring change, supplies monotonic `frameSeq`, `passes`, `prepassRan`, `resolvedHistory`, and `dtS` on `FrameContext`, swaps `history` only after a frame containing an order-`800` pass submits cleanly, and hands final output (`outputView`, `outputTexture`, `outputFormat`, `postToneMapHooks`) straight to the pass at `PASS_ORDER.post` (`850`) when present — keeping M1's `ToneMap` fallback otherwise and guarding `postToneMapHooks` via `postToneMapHooksRan` so accessibility hooks fire exactly once.
- **Prepass (`150`) and scene copy (`270`)** — `packages/render/src/prepass/pass.ts`, `packages/render/src/scene-copy/pass.ts` (both gated behind `export const flag = 'render-hifi'`):
  - `PrepassPass` opens one shared `'opaque'` render pass writing reversed-Z depth (`clear` to `0`, compare `'greater'`), `normalRoughness` (cleared to `(0.5, 0.5, 1, 0)`), and `motion` (cleared to `MOTION_CLEAR_VALUE = 2` so resolve distinguishes untouched sky from static geometry), marks `ctx.prepassRan = true`, and opens the read-only depth `'waterSurface'` pass only when at least one pass sets `prepassKind = 'waterSurface'` (plus a single clear pass if the last water drawer is removed).
  - `SceneCopyPass` copies internal scene colour into `sceneCopy` (and internal depth into `depthCopy` when opted in) using reused descriptor objects.
- **Neutral WGSL hook stubs** (aligned with sibling M1.5 branches):
  - `packages/render/src/shadows/shadow-at.wgsl`: `shadowAt(camRelPos, normal) -> f32` (`1.0`, matches `#156` PR `#360`).
  - `packages/render/src/ambient/ambient-at.wgsl`: `ambientAt(screenUv, bakedHorizonAo, linearDepthM) -> f32` (`1.0`, matches `#158` agreed 3-arg signature; PR `#364` currently defines a 5-arg helper accepting `gtaoStrength, packedTex` and should wrap the 3-arg entry point with module-scope bindings when replacing the stub).
  - `packages/render/src/reflections/reflection-at.wgsl`: `sampleReflectionProbe(reflectDir, roughness)` and `reflectionAt(uv, reflectDir, roughness)` (`vec3(0.0)`, matches `#160` PR `#362`).
  - `packages/render/src/vegetation-look/foliage.wgsl`: `shadeFoliage(baseLit, albedo, normal, viewDir, sunDir, sunColor, thickness, shadow) -> vec3<f32>` (`baseLit`, matches `#162`).
  - `packages/render/src/vegetation-look/wind.wgsl`: `windOffset(worldPos, stiffness, phase, wind) -> vec3<f32>` (`vec3(0.0)`, `stiffness = 1.0` rigidly pinned, matches `#162`).
- **Terrain pass wiring** — `packages/render/src/terrain/pass.ts`:
  - Composes `terrain.wgsl` (left untouched so `wgsl-compile.browser.test.ts` keeps compiling it standalone) with `OCTAHEDRAL_WGSL`, `ambient-at.wgsl`, `shadow-at.wgsl`, the hooked lighting expression (`shadedAlbedo * hemi * ao + (diffuse + spec) * shadow`), and `fsPrepass`.
  - Exposes `prepassKind = 'opaque'` and `prepass(ctx, pass)`, sharing `#prepareDraws` across `prepass` (150) and lit `encode` (200) keyed by `ctx.frameSeq` (immune to mid-frame aborts), and switches to `depthCompare: 'equal'` with a read-only depth attachment whenever `ctx.prepassRan` is true.
- **Tests, workbench & GPU check**:
  - `packages/render/src/frame/hifi-targets.test.ts` (7 pure-Node unit tests)
  - `packages/render/src/frame/hifi.browser.test.ts` (3 WebGPU integration tests, including pixel-identical M1 vs prepass+stubs terrain comparison)
  - `packages/render/workbench/hifi.html` + `packages/render/src/frame/hifi-workbench.ts` (debug overlay viewing `lit`, `depth`, `normalRoughness`, `roughness`, `motion`, `waterSurface`, `sceneCopy`, `ambient`, `reflection`, `history`)
  - `tools/bench/gpu-checks/render-hifi-integration.ts` (measures `gpu.prepass`, `gpu.terrain` equal vs greater, `gpu.scene-copy`, `frame.render` CPU, and target VRAM at laptop 1080p and hero 1440p)

## Verification

### CPU checks (passed on working tree before commit)
- `biome check` across all 15 touched TS/HTML files: `0` errors, `0` warnings.
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/tool-bench exec tsc --noEmit`: PASS.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/{camera,interval,view,uniforms,hifi-targets,passes}.test.ts`: `6/6` files, `26/26` tests PASS.
- `pnpm --filter @arcward/tool-bench exec vitest run src/discover.test.ts`: `1/1` file, `3/3` tests PASS (`render-hifi-integration` discovered).

### GPU checks
- Queued behind active Mac GPU lock holders (`render-taa`, `render-sky`) for headless Apple Metal 3 browser tests (`hifi.browser.test.ts`, `renderer.browser.test.ts`, `wgsl-compile.browser.test.ts`, `terrain/pass.browser.test.ts`) and `node tools/bench/gpu-checks/render-hifi-integration.ts --headless`.

## Remaining before marking ready

1. Commit headless Apple Metal 3 browser test + `render-hifi-integration` GPU check results and inspect debug-view screenshots.
2. Wait for `main-red` (`#387`), `#84` (`render-ground-cover`, PR `#310`), and `#85` (`render-trees`, PR `#344`) to clear/merge on `main`.
3. Merge `origin/main`, add matching `prepass(...)`, `depthCompare: 'equal'`, and neutral WGSL hook wiring (`ambientAt`, `shadowAt`, `shadeFoliage`, `windOffset`) to `trees/pass.ts` and `groundcover/pass.ts`, and re-run `pnpm check` + GPU check.

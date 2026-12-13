# 2026-12-12 — Wire Next-Gen WebGPU Render Flags (`hiz-cull`, `taau-reactive`, `froxel-volumetrics`) in `@arcward/render`

- **Issues:** `Refs #5376`, `Refs #4722`
- **Branch:** `antigravity/feat-5376-wire-nextgen-render-flags`
- **Owned Files:**
  - `packages/render/src/frame/nextgen-hooks.ts` (`476 <= 600` LOC)
  - `packages/render/src/frame/renderer.ts` (`1864 <= 1867` LOC allowlist cap)
  - `packages/render/src/worker.ts` (`758 <= 759` LOC allowlist cap)
  - `packages/render/src/frame/nextgen-hooks.test.ts`
  - `packages/render/src/frame/nextgen-hooks.browser.test.ts`
  - `packages/render/src/worker.test.ts`
  - `apps/web/src/flag-hub/flag-registry-single-source.test.ts` (staged `NOT_A_SETTING` exemption for `hiz-cull`, `taau-reactive`, `froxel-volumetrics`, approved by coordinator `#13635` until follow-up web Flag Hub PR lands)

## Summary of Changes

1. **`nextGenOptionsFromFlags(flags)` (`packages/render/src/frame/nextgen-hooks.ts`):**
   - Maps `'hiz-cull'` -> `hizOcclusion: true`
   - Maps `'taau-reactive'` -> `reactiveMask: true`, `rcasSharpness: 0.55`
   - Maps `'froxel-volumetrics'` -> `froxelVolumetrics: true`
   - Defaults every option to `false` (and omits `rcasSharpness` when `'taau-reactive'` is absent so zero extra GPU textures/passes run on bare `/`).
2. **Hi-Z `TreePass` + `GroundCoverPass` Compatibility & `usePrevViewProj` Synchronization (`nextgen-hooks.ts`):**
   - `NextGenFramePlumbing.afterPass` builds `HiZPyramid` right after `PrepassPass.encode()`, while `TreePass` & `GroundCoverPass` cull inside `preparePrepass()` (reading the previous frame's pyramid). Set `snap.usePrevViewProj = true` so camera pans project with `frame.prevViewProj`.
   - Fixed `applyHiZToTarget` to toggle `setHiZCullEnabled(snap !== null)` and pass 5 positional arguments (`view, mip0Width, mip0Height, mipCount, usePrevViewProj`) to `GroundCoverPass` (`name === 'groundcover'`) while passing `HiZPyramidSnapshot | null` to `TreePass` (`name === 'trees'`).
3. **Froxel Volumetric Mode & Cloud-Shadow Forwarding (`nextgen-hooks.ts`, `renderer.ts`):**
   - Extended `NextGenRendererOptions` / `NextGenFramePlumbing` / `Renderer` with `froxelVolumetrics` and `setFroxelVolumetrics(enabled)`, forwarding `setVolumetricsEnabled(...)` to `AtmoHifiPass` when configured.
   - Added `NextGenFramePlumbing.afterPrepareShadows(ctx, passes)` invoked after `prepareShadows` in `Renderer`, forwarding `CloudsPass.shadowMap` (`view`, `matrix`) onto `ctx.cloudShadowView` / `ctx.cloudShadowMatrix` / `ctx.cloudShadowEnabled` when `froxelVolumetrics` is active (cleared cleanly in `prepareFrame` and `finishFrame`).
4. **Worker Flag Wiring (`packages/render/src/worker.ts`):**
   - Passed `...nextGenOptionsFromFlags(flags)` into `new Renderer({ ... })` inside `startRenderWorker`.

## Checks & Apple Metal 3 Hardware Measurements
- **LOC Ratchets:** `packages/render/src/worker.ts`: `758 <= 759`; `renderer.ts`: `1864 <= 1867`; `nextgen-hooks.ts`: `476 <= 600`.
- **Off-GPU Strict Check (`b84c96527`):** `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `21 s` (`21/21` repo checks, `7/7` Turbo tasks, `@arcward/render` lint/typecheck/test:node, `@arcward/web` lint/build/bundle-budget/`383/383` Node tests).
- **Metal 3 Targeted Browser Tests (`apple · metal-3`, `f7912b5c9`):**
  - `nextgen-hooks.browser.test.ts` (`2/2`), `renderer.browser.test.ts` (`9/9`), `trees/hiz-cull.browser.test.ts` (`1/1`, `sw=false visible=34->10 diffPct=0.0000%`), `groundcover/hiz-cull.browser.test.ts` (`1/1`, `clumps baseline=2881, clearSky=2881, halfRidge=1440, fullRidge=0`): `4/4` files / `13/13` tests passed in `3.46 s`.
  - `atmosphere-hifi/{pass,froxel-volumetrics}.browser.test.ts`: `2/2` files / `12/12` tests passed in `2.18 s` (`froxel(64x36x32)=0.1575 ms`, `apply=0.3806 ms`).
- **Paired Metal 3 `ABBAABBA` Whole-Scene Comparison (`macbook-coastal-high-fixed`, `macbook-into-the-ground-high-fixed`, unquantized Dawn timestamps):**
  - **Default OFF vs `?flags=hiz-cull,taau-reactive,froxel-volumetrics` (`errs A=0, B=0`):**
    - `macbook-coastal-high-fixed`: `gpu.frame 6.079 -> 6.208 ms` (`+0.130 ms` / `+2.14%`), `gpu.prepass 0.863 -> 0.982 ms` (`+0.118 ms` Hi-Z pyramid), `gpu.terrain 2.705 -> 2.631 ms` (`-0.074 ms`), `gpu.resolve 0.740 -> 0.766 ms` (`+0.026 ms`), `gpu.post 0.327 -> 0.392 ms` (`+0.065 ms` RCAS `0.55`).
    - `macbook-into-the-ground-high-fixed`: `gpu.frame 6.264 -> 6.310 ms` (`+0.046 ms` / `+0.73%`), `gpu.prepass 0.972 -> 1.030 ms` (`+0.058 ms`), `gpu.terrain 3.245 -> 3.099 ms` (`-0.146 ms`), `gpu.resolve 0.703 -> 0.716 ms` (`+0.012 ms`), `gpu.post 0.329 -> 0.397 ms` (`+0.068 ms`).
  - **`?flags=atmo-hifi` vs `?flags=atmo-hifi,froxel-volumetrics` (`macbook-coastal-high-fixed`, `ABBAABBA`, `errs A=0, B=0`):**
    - `gpu.atmosphere-hifi 0.031 -> 0.052 ms` (`+0.021 ms`), `gpu.frame 6.279 -> 6.203 ms` (`-0.076 ms` / `-1.22%`).
  - **All 4 real passes active (`?flags=atmo-hifi,hiz-cull,taau-reactive,froxel-volumetrics`, `sw=false`):**
    - `macbook-coastal-high`: `errs=[]`, `atmoHifi=0.046 ms`, `resolve=0.728 ms`, `post=0.390 ms`.
    - `macbook-into-the-ground-high`: `errs=[]`, `atmoHifi=0.031 ms`, `resolve=0.695 ms`, `post=0.390 ms`.
- **Visual Parity (`@arcward/tool-bench` `visual/visual.test.ts` on `apple · metal-3`):**
  - `17/17` passed in `24.61 s` (`ref-first-light 0.00%`, `ref-high-day 0.94%`, `ref-into-the-ground 0.73%`, `ref-into-the-star 0.00%`, `ref-long-dusk 0.01%`, `ref-under-the-plate 2.15%`; baseline suite pass on `f7912b5c9`).
- **Final Strict Check:** `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` run on the final merged PR head (receipt posted on PR `#5561`).

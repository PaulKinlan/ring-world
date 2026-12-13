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

## Checks (Off-GPU Draft Stage)
- `packages/render/src/worker.ts`: `758 <= 759` LOC; `renderer.ts`: `1864 <= 1867` LOC; `nextgen-hooks.ts`: `476 <= 600` LOC.
- `TURBO_FORCE=true pnpm check --strict --browser=none`: pending execution below.
- Metal 3 `nextgen-hooks.browser.test.ts`, paired `ABBAABBA` flag comparison (`hiz-cull`, `taau-reactive`, `froxel-volumetrics`), `17/17` `visual.test.ts` parity, and full `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`: queued for `[chromium-slot]`.

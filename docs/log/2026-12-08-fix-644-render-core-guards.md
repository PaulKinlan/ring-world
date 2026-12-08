# 2026-12-08 — Fix #644: Render core GPU resource leaks on re-init/downgrade and non-finite input guards

**Tool / model:** Antigravity (`gemini-4-neon`)
**Issue:** #644 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-644-render-core-guards`

## Summary of fixes

Proactive audit of `packages/render/src/{device,frame,shadows}/**` (100% disjoint from open render PRs `#564`, `#592`, `#600`, `#607`, `#612`, `#622`, `#623`):

1. **`packages/render/src/device/gpu-timer.ts` (`GpuTimer.#read`):**
   - Wrapped `getMappedRange` + histogram updates in `try / catch / finally` so `rb.buffer.unmap()` (guarded against destroyed/unmapped buffers) and `rb.state = 0` always run even on device loss or readback errors, preventing permanent readback ring-slot leaks and spurious `onFrameTotal` callbacks.
2. **`packages/render/src/shadows/{heightfield,cascade-part,contact}.ts`:**
   - `HeightfieldPart.init()` now calls `this.destroy()` before allocating its 6 textures and 2 buffers, and `destroy()` nulls all buffer/pipeline/layout/pass handles and resets `#sourceGeneration = -1` (preventing ~12 MB VRAM leaks and stale bind groups on `ShadowsPass` re-init).
   - `CascadeShadowPart.init()` calls `this.destroy()` before allocating `#casterBuffer`, resets `#lastSize = -1` and `#clear = false` in `destroy()`, and guards non-finite `fovRad`/`width`/`height` in `encode()`.
   - `ContactShadowPass.encode()` immediately destroys its screen-sized `#tex` via `#releaseTarget()` when downgrading to a tier without `contactShadows` (e.g. `hero` -> `laptop`), and clamps non-finite/non-positive dimensions to `>= 1`.
3. **`packages/render/src/frame/{targets,output,hifi-targets}.ts`:**
   - Clamped non-finite and `< 1` extents to `>= 1` in `SceneTargets.ensure` (and reset `width`/`height` in `destroy()`), `TextureOutput` (`constructor`/`resize`/`current`), and `HifiTargets.ensure` (`#depthCopy` and stored extents) so collapsed `0×0` or non-finite viewports never trigger WebGPU `GPUValidationError`.
4. **`packages/render/src/frame/{camera,view}.ts` & `packages/render/src/shadows/cascades.ts`:**
   - Guarded non-finite/degenerate `fovY`, `aspect`, `yaw`, and `pitch` in `viewProjection`; non-finite/`tickMs <= 0` in `tickAlpha`; non-finite `alpha`, `fovRad >= Math.PI`, `yaw`, `pitch`, and look deltas in `interpolateView`; non-finite `cam`/non-positive `circumferenceM` in `updateOrigin`; and `NaN` `cascades`/`mapSize`/`fovRad`, `mapSize <= 2 * CASCADE_MARGIN_TEXELS`, `distanceM = Infinity`, and non-finite camera poses in `cascadeSphere`, `cascadeRadius`, and `computeCascades`.
5. **Regression tests:**
   - Added unit tests in `device/gpu-timer.test.ts`, `frame/camera.test.ts`, `frame/view.test.ts`, `shadows/cascades.test.ts`, and `shadows/lifecycle.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check packages/render/src/device packages/render/src/frame packages/render/src/shadows`: 55 files, 0 issues
- `tsc --noEmit -p packages/render/tsconfig.json`: PASS
- `@arcward/render` Node unit tests: **50/50** files, **325/325** tests PASS (`3.65 s`)
- `@arcward/render` Chromium tests (`shadows/{pass,contact,cascade-part,heightfield}`, `frame/{renderer,hifi}`): **6/6** files, **27/27** tests PASS (`2.30 s`, Apple Metal 3).

## Left unfinished

None.

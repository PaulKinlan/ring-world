# 2026-12-10 — ModelPass accurate shadow `activeCascadeMask`

**Author / Tool:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/perf-models-shadow-cascade-mask`

## Root Cause

`ModelPass.#caster` (`packages/render/src/models/pass.ts`) omitted `activeCascadeMask` (`undefined`) and ignored the `cascades: CascadeFrame` argument in `prepareShadow`. In `CascadeShadowPart.encode()`, any registered caster with `activeCascadeMask === undefined` falls back to `0xffffffff`, forcing all 4 (`2048×2048` on hero) shadow cascade depth render passes open every frame even when 0 models were nearby, unloaded, or completely outside shadow cascade range (`+2.55 ms` GPU overhead on `vurme-forest-models-high`).

## Changes

- **`packages/render/src/models/pass.ts`**
  - Exported pure zero-allocation `computeModelShadowCascadeMask(instances, instanceCount, radii, cascades, reachM, drawableModels, modelLimit)` computing the union bitmask (bit `c` = cascade `c`) of cascades whose light-space sphere along `cascades.sun` (within `CASTER_REACH_M`) overlaps at least one active, drawable model instance bounding sphere `(x, y, z, boundsM.radius * scale)`.
    - Matches `modelPlacePos` in `model.wgsl.ts` (rigid yaw + ring curvature rotations preserve `boundsM.radius` around `inst.pos`) and `cullShadowCasterSpheres` in `shadows/casters.ts`.
    - Short-circuits as soon as all valid cascade bits are set and skips already-set cascade bits in inner iterations.
  - Wired `ModelPass.#caster` with a live `activeCascadeMask` getter backed by `#shadowCascadeMask`, updated in `#prepareShadow(ctx, cascades)` right after `#prepare(ctx)`.
  - Fast-returns `0` when `#entries === 0`, pipelines/bind group are not ready, no active model has a drawable LOD/resident store buffer (`#hasDrawableShadowMesh`), or `cascades.count === 0` / `sunZ <= 0`.
  - Guarded `#drawShadow(pass, cascade)` against `(this.#shadowCascadeMask & (1 << cascade)) === 0`, reset `#shadowCascadeMask = 0` on `destroy()` and `setInstances(..., 0)`, and exposed read-only `ModelPass.shadowCascadeMask`.
- **`packages/render/src/models/pass.test.ts`**
  - Added pure-Node unit tests for `computeModelShadowCascadeMask` (0 instances, invalid/faded/zero-scale/non-drawable/NaN instances, out-of-range, near all-cascade, far-cascade-only, upstream reach bounds, behind-camera casters shading forward along angled sun, sun below horizon).
  - Added `ModelPass` + `CascadeShadowPart` integration test verifying `activeCascadeMask === 0` and `part.stats.passes === 0` in steady state with 0 instances, out-of-range instances, or empty-LOD meshes, and exact partial cascade activation for outer-only vs near instances.
- **`packages/render/src/models/pass.browser.test.ts`**
  - Extended real Apple Metal 3 WebGPU `ModelPass shadows (WebGPU)` test to assert `shadowCascadeMask & 1 === 1` and crisp shadow parity when a cube is present, `shadowCascadeMask === 0` + `part.stats.passes === 0` steady-state with 0 or out-of-range instances, and cascade 0 skipping when a cube sits strictly in outer cascades, with 0 GPU validation errors.

## Verification & Measurements

- `pnpm --filter @arcward/render test src/models/pass.test.ts`: **13/13 passed** (`36 ms`).
- `pnpm --filter @arcward/render test:browser src/models/pass.browser.test.ts` (Apple Metal 3 WebGPU): **13/13 passed** (`330 ms`), 0 GPU validation errors.
  - `models prepare` (4,096 instances): median `0.080 ms`, worst `0.160 ms`.
  - `gpu.models` laptop 1080p: `p50=0.7498 ms`, `p95=0.7691 ms`; hero 1440p: `p50=1.1664 ms`, `p95=1.1942 ms`.
- Full `pnpm check --strict` run on latest commit with latest `origin/main` merged in (recorded on PR comment).

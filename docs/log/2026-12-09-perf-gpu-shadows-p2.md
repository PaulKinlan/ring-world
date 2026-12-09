# 2026-12-09 — gpu.shadows PR 2/2: TreeShadowCaster activeCascadeMask, workgroup histogram & zero-trig vsShadow (#736, #1067, #1198)

Tool / model: `[antigravity gemini-flash-next]`

## What was done

Landed cleanly on top of `#1218` (`cef9cb72`) and `#1227` (`4472022e`) across `packages/render/src/trees/shadow-caster.{ts,test.ts}`, `shadow-cull.wgsl`, and `shadow-draw.wgsl`:

- **Activated `CascadeShadowPart` clear-skipping for `TreeShadowCaster` (`shadow-caster.ts`):**
  - Added `activeCascadeMask` (initialized to `0`, updated to active tile bitmask when `prepareShadow` dispatches compute, reset to `0` at night / empty frames / `destroy()`).
  - Previously `TreeShadowCaster.activeCascadeMask` was `undefined`, forcing `CascadeShadowPart` (`#1227`) to fall back to `0xffffffff` and re-clear Cascade 3 every frame even though `MAX_TREE_SHADOW_CASCADES = 3`.
- **Early rank & sub-texel sapling culling before `cylinderCamRelPos` (`shadow-cull.wgsl`, `shadow-caster.ts`):**
  - Added `SHADOW_MIN_BOUND_TEXELS = [0, 2.5, 4.5, 0]` (`minBoundR` uniform slot) so sub-texel saplings on Cascades 1–2 and rank-thinned/disabled cascades are rejected before unpacking tile-local positions or running `cylinderCamRelPos`.
- **Workgroup-local histogramming in `csShadowCount` (`shadow-cull.wgsl`):**
  - Replaced per-instance global `atomicAdd(&counters[...], 1u)` with `var<workgroup> wgCounts: array<atomic<u32>, SHADOW_BUCKET_COUNT>` accumulated locally per 64-thread workgroup and flushed once per non-zero bucket.
- **Precomputed per-instance transforms & zero-trig depth vertex shader (`shadow-cull.wgsl`, `shadow-draw.wgsl`, `shadow-caster.ts`):**
  - Compute `cos(yaw)`, `sin(yaw)`, and `primarySway` (for Cascades `0..1` only; `0.0` on Cascade `2+`) once per emitted tree instance in `csShadowScatter` (`VisibleShadowTree.yawAndSway`).
  - Stripped unused `@location(1) normal` from `vsShadow` pipeline vertex attributes and removed all per-vertex `cos()`/`sin()` trig and secondary wind sway from `vsShadow`.

## Verification & measurements

All checks run on latest code (`origin/main@13f41d2d`):

- `pnpm --filter @arcward/render exec biome check --write src/trees/shadow-caster.ts src/trees/shadow-caster.test.ts`: 2 files, 0 errors, 0 warnings.
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/ src/shadows/`: **13 files, 97/97 tests PASS** (`2.93 s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts src/shadows/cascade-part.browser.test.ts src/shadows/pass.browser.test.ts`: **3 files, 19/19 tests PASS** (`2.90 s` on Apple Metal 3, `warm encode CPU max=0.110 ms`).
- `node tools/check/src/cli.ts`: **PASS**.
- `pnpm turbo run typecheck lint --affected`: **4/4 PASS** (`@arcward/render`, `@arcward/web` typecheck + lint, `1.244 s`).
- `pnpm --filter @arcward/web build`: **PASS** (`512` modules, `522 ms`).
- Apple Metal 3 `pnpm bench --headless --duration 4`:
  - `ref-into-the-ground` (high): `gpu.shadows` `p50 0.24 ms` / `p95 0.85 ms` / `p99 1.29 ms` (vs clean `origin/main@02444677` baseline `p50 0.25 ms` / `p95 0.58 ms` / `p99 2.08 ms`).
  - `great-noon-walk` (high): `gpu.shadows` `p50 0.03 ms` / `p95 0.05 ms` / `p99 0.24 ms`.
  - `great-forest-walk` (low): `gpu.shadows` `p50 0.12 ms` / `p95 0.62 ms` / `p99 1.51 ms` (baseline `0.11 ms` / `0.62 ms` / `0.76 ms`; note `gpu.trees = 0.00 ms` within 4s async asset stream window).
  - `ref-first-light` (high): `0` regressions (`render.frame p50 0.52 ms`).

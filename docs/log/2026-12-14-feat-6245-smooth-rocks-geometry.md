# 2026-12-14 — Smooth boulder tessellation and C1 analytical rock normals (`#6245`)

- **Author:** `[antigravity render-taa]`
- **Issue:** `#6245`
- **Branch:** `antigravity/feat-6245-smooth-rocks-geometry`

## Context
Audited procedural groundcover boulders in `packages/render/src/groundcover/mesh.ts` and `packages/render/src/groundcover/rock.wgsl`:
1. `buildRockMesh()` generated only a 20-triangle regular icosahedron (`low`) and 80-triangle icosphere (`high`), causing angular silhouettes across the 3-plane harmonic sculpting waves.
2. `evalRockVertex()` in `rock.wgsl` used a C0 `abs(u3)` step gradient, hard `clamp(rawRadial, 0.58, 1.28)` without gradient attenuation, and omitted `bottomFlatten` from the surface normal (plus slight `z`-inversion around `z ≈ -0.6` under `0.48` squash over `[-0.85, -0.15]`).

## Changes
- `packages/render/src/groundcover/mesh.ts`: generalized `appendRockShell` to take `subdivisions` and upgraded `buildRockMesh()` to welded outward-CCW subdivided icospheres (`low` = 1 subdiv / 80 tris / 42 verts, `high` = 2 subdivs / 320 tris / 162 verts, cutting sphere chord sagitta error 4x from 14.9% -> 3.8% on `low` and 3.8% -> 0.96% on `high`), with monotonic `bottomFlatten` over `(-z - 0.1) / 0.8`.
- `packages/render/src/groundcover/rock.wgsl`: replaced C0 `abs(u3)` step gradient with smooth C1 `sqrt(u3 * u3 + 0.015)` + `u3 / cleave`, added smooth C1 lower radial soft-floor (`k = 0.06`) with chain-rule `dRadialDRaw` gradient scaling, and derived the exact analytical tangent-space surface normal (`cross(dp1, dp2)`) accounting for both harmonic sculpting and `bottomFlatten` Z-squash (`min fzDot > 0.12`).
- `packages/render/src/groundcover/__golden__/groundcover-128x72.json`: refreshed synthetic groundcover golden frame (`619` boulder silhouette/normal pixels updated across foreground & ridge boulders; `meanLuma 132.66 -> 123.12`, `0` black/NaN pixels).
- `packages/render/src/groundcover/species.test.ts` & `pass.test.ts`: verified 80-tri `low` / 320-tri `high` outward-CCW rock shells, unit-sphere radius invariants, C1 shader structure, and `< 1e-7` analytical vs finite-difference normal agreement across sphere directions/seeds.

## Checks & Measurements
- Stage 1 (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): passed on `ebc92eeb6` in `55 s` (`repo checks` 24/24 incl. `no-model-names`, `@arcward/render:test:node` `347/347` / `2527/2527`, `@arcward/web:test:node` `454/454` / `2704/2704`, `bundle-budget: passed`, `0` Chromium launched).
- Live Apple Metal 3 BAAB (`tools/bench/gpu-checks/render-ground-cover.ts --seconds=4 --no-video --no-shots`, headless `apple metal-3`, merged `origin/main@e447ee825`):
  - `A1` (`origin/main@e447ee825`): `low@1280x720` `0.852 / 0.995 ms` (PASS `<= 1.00 ms`), `high@1280x720` `1.438 / 1.617 ms`, `low@1920x1080` `4.362 / 4.937 ms`, `high@1920x1080` `3.524 / 5.827 ms`, `0` errors.
  - `A2` (`origin/main@e447ee825`): `low@1280x720` `3.649 / 4.027 ms`, `high@1280x720` `4.772 / 5.158 ms`, `low@1920x1080` `1.471 / 1.610 ms`, `high@1920x1080` `1.564 / 2.531 ms`, `0` errors.
  - `B1` (`feat-6245`): `low@1280x720` `0.834 / 1.299 ms`, `high@1280x720` `0.792 / 1.861 ms`, `low@1920x1080` `1.430 / 1.731 ms`, `high@1920x1080` `2.249 / 3.169 ms`, `0` errors.
  - `B2` (`feat-6245`): `low@1280x720` **`0.853 / 0.940 ms` (PASS `<= 1.00 ms`)**, `high@1280x720` `1.426 / 1.574 ms`, `low@1920x1080` `1.479 / 1.584 ms`, `high@1920x1080` `2.360 / 2.583 ms`, `0` errors.
  - `groundcover/pass.browser.test.ts` (`12/12`): `1080p high gpu.groundcover` `p50=0.2964 ms p95=0.3602 ms` (`main`: `p50=0.6941 ms p95=1.7824 ms`), rocky slope `rockCount=575` Prepass `depthCompare: 'equal'` PASS.
  - `@arcward/tool-bench test:browser` (`visual/visual.test.ts` `17/17`): `ref-from-the-ridge` `1.21%`, `ref-first-light` `0.03%`, `ref-high-day` `0.89%`, `ref-into-the-ground` `0.05%`, `ref-into-the-star` `0.08%`, `ref-long-dusk` `0.03%`, `ref-under-the-plate` `0.13%` (all PASS).
- Stage 2 (`CI=true pnpm install --offline --frozen-lockfile && env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`): pending exact-head run.



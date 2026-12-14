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
- `packages/render/src/groundcover/species.test.ts` & `pass.test.ts`: verified 80-tri `low` / 320-tri `high` outward-CCW rock shells, unit-sphere radius invariants, C1 shader structure, and `< 1e-7` analytical vs finite-difference normal agreement across sphere directions/seeds.

## Checks & Measurements
- Stage 1 (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): passed (`repo checks` 24/24 incl. `no-model-names`, `@arcward/render:test:node` `347/347` / `2527/2527`, `@arcward/web:test:node` `454/454` / `2704/2704`, `bundle-budget: passed`, `0` Chromium launched).
- Stage 2 (Live Metal 3 BAAB + `pnpm check --strict`): pending `[chromium-slot]`


# 2026-12-14 — Smooth boulder tessellation and C1 analytical rock normals (`#6245`)

- **Author:** `[antigravity render-taa]`
- **Issue:** `#6245`
- **Branch:** `antigravity/feat-6245-smooth-rocks-geometry`

## Context
Audited procedural groundcover boulders in `packages/render/src/groundcover/mesh.ts` and `packages/render/src/groundcover/rock.wgsl`:
1. `buildRockMesh()` generated only a 20-triangle regular icosahedron (`low`) and 80-triangle icosphere (`high`), causing angular silhouettes across the 3-plane harmonic sculpting waves.
2. `evalRockVertex()` in `rock.wgsl` used a C0 `abs(u3)` step gradient, hard `clamp(rawRadial, 0.58, 1.28)` without gradient attenuation, and omitted `bottomFlatten` from the surface normal (plus slight `z`-inversion around `z ≈ -0.6` under `0.48` squash over `[-0.85, -0.15]`).

## Changes
- `packages/render/src/groundcover/mesh.ts`: subdivided welded outward-CCW icospheres (`low` = 1 subdiv / 80 tris, `high` = 2 subdivs / 320 tris) with monotonic `bottomFlatten` (`(-z - 0.1) / 0.8`).
- `packages/render/src/groundcover/rock.wgsl`: C1 smooth cleavage, C1 lower radial soft-floor with chain-rule gradient scaling, and exact analytical tangent-space surface normal including `bottomFlatten`.
- `packages/render/src/groundcover/species.test.ts` & `pass.test.ts`: tessellation, outward CCW, C1 normal continuity, and f16 parity coverage.

## Checks & Measurements
- Stage 1 (`pnpm check --strict --browser=none`): pending
- Stage 2 (Live Metal 3 BAAB + `pnpm check --strict`): pending

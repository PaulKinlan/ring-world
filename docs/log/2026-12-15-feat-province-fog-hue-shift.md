# 2026-12-15 — Wire `RingProvinceMutation.fogHueShiftRgb` into Province Aerial Perspective (#6620)

**Issue:** `#6620` (`Refs #5375`)  
**Branch:** `antigravity/feat-province-fog-hue-shift`  
**Owner:** `[antigravity render-terrain]`  
**Scope:** `packages/render/src/terrain/materials/{province-mutations,provinces,index}.ts`, `packages/render/src/terrain/{terrain-material,surface-helpers}.wgsl`, and unit tests (`0` edits to `packages/core`, `0` extra GPU buffers/draw calls, `0.00 ms` per-frame GPU delta).

## What Changed

1. **Fixed worldgen `0.5`-centered `fogHueShiftRgb` normalization (`packages/render/src/terrain/materials/province-mutations.ts`):**
   - `@arcward/worldgen`'s `deriveRingProvinceMutations` outputs `fogHueShiftRgb` as a `0.5`-centered linear RGB fog tint (`mixRgb([0.5, 0.5, 0.5], fogTarget, ...)`, e.g. `[0.32, 0.47, 0.62]`). Previously `applyRingProvinceMutation` clamped raw values directly into `[-0.18, 0.18]`, saturating all three channels to `[+0.18, +0.18, +0.18]` gray on real worldgen rings.
   - Added `normalizeFogHueShiftRgb`, which detects `0.5`-centered `[0..1]` tints (`max > 0.25`) and recenters them cleanly as `clamp((ch - 0.5) * 0.5, -0.18, 0.18)` while preserving exact signed `[-0.18, 0.18]` deltas, mapping non-finite channels to `0`, and returning `[0, 0, 0]` when absent.
2. **Packed `fogHueShift` into `SurfaceMaterialUniforms` (`packages/render/src/terrain/materials/{provinces,index}.ts`):**
   - Extended `SurfaceMaterialUniforms` by one `vec4<f32>` slot (`46 x vec4 = 736` bytes, `SURFACE_FOG_HUE_SHIFT_WORD = 180`), packing normalized `fogHueShiftRgb` into `vec4 45` (`[0, 0, 0, 0]` on canonical `amber-hollow` / unmutated provinces).
3. **Applied restrained province aerial perspective in terrain shading (`packages/render/src/terrain/{terrain-material,surface-helpers}.wgsl`):**
   - Added `surfaceApplyFogHueShift(albedo, d)` inside `terrain-material.wgsl` and called it at the end of both `evaluateTerrainSurfaceGrad` (near) and `evaluateTerrainSurfaceFar` (far `>= 530 m`).
   - Exact zero-op early return (`if (mag <= 1e-5) return albedo;`) on canonical `[0, 0, 0]` provinces, keeping all `17/17` `amber-hollow` `ref-*` metal-3 baselines bit-for-bit untouched.
   - On mutated alien provinces, smoothly ramps from `350 m` to `5,500 m` (max `42%` blend toward a luma-matched atmospheric tint shifted by `fogHueShift * 0.65`) before lighting so distant ridges inherit distinct province mist while darkening naturally at night. `fsM1` remains untouched (`0` M1 bind-group changes).

## Empirical Measurements (`{ ringClass: 'small' }, { classAtmosphere: true, terrainVersion: 2 }`)

| Ring (`star / province`) | Raw worldgen `fogHueShiftRgb` | Before | After (`SURFACE_FOG_HUE_SHIFT_WORD`) |
| --- | --- | --- | --- |
| `amber-hollow` (canonical) | omitted | unread | `[0, 0, 0]` (exact zero-op) |
| `amber-reach` (`binary / banded-reach`) | `[0.347, 0.491, 0.706]` | clipped `[0.18, 0.18, 0.18]`, unread | `[-0.076, -0.005, +0.103]` |
| `velvet-spire` (`yellow / stillwater-pans`) | `[0.284, 0.300, 0.570]` | clipped `[0.18, 0.18, 0.18]`, unread | `[-0.108, -0.100, +0.035]` |
| `cinder-basin` (`red / redwold`) | `[0.454, 0.463, 0.546]` | clipped `[0.18, 0.18, 0.18]`, unread | `[-0.023, -0.018, +0.023]` |
| `frost-arch` (`white / needle-sea`) | `[0.437, 0.484, 0.545]` | clipped `[0.18, 0.18, 0.18]`, unread | `[-0.032, -0.008, +0.023]` |
| `lapis-reef` (`red / bloom-downs`) | `[0.402, 0.244, 0.577]` | clipped `[0.18, 0.18, 0.18]`, unread | `[-0.049, -0.128, +0.039]` |

## Verification

- **Stage 1 (`0` Chromium, `origin/main@1b640967`):**
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` -> **`pnpm check passed on 163684b24 in 50 s`** (`24/24` repo checks `5.5 s`, `7/7` affected lint/typecheck/Node tests/build `43.6 s` incl. `@arcward/render` lint `1353` clean / `test:node` + `materials.test.ts` `18/18` + `province-mutations.test.ts` `3/3` + `pass-lifecycle.test.ts` `29/29`, `@arcward/web` `472/472` / `2873/2873` + `vite build`, `bundle-budget: passed`).
- **Stage 2 (full `[chromium-slot]` on merged `origin/main@7ebc39a3d`, code commit `cee6aba6d`):**
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict` -> **`pnpm check passed on cee6aba6d in 93 s`** (`24/24` repo checks `4.4 s`, `7/7` affected tasks `33.5 s` incl. `@arcward/render` lint `1354` clean / `test:node` `346/346` (`2564/2564`), `@arcward/web` `test:node` `473/473` (`2885/2885`) + `vite build`, `bundle-budget: passed`, `@arcward/render:test:browser` `193 passed | 1 skipped (194)` / `591 passed | 1 skipped (592)` in `54.9 s`, `0` retries).
  - `env -u CI pnpm --filter @arcward/tool-bench test:browser` -> **`17/17` passed in `20.26 s`** (`apple · metal-3`; `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.83%`, `ref-into-the-ground` `0.03%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.29%` — all `7/7` canonical `amber-hollow` views unchanged within metal-3 jitter).
  - `Workers Builds: arcward`: `completed / success` on `cee6aba6d`.

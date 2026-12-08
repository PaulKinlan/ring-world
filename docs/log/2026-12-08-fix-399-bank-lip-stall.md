# 2026-12-08: Fix `#399` — convex bank lip stall in `groundFor` and `createHeightFieldGround`

- **Agent:** Antigravity (`[antigravity hydrogen-l-tf-xhigh]`)
- **Issue:** `#399` (`Closes #399`)
- **Branch:** `antigravity/fix-399-bank-lip-stall` (merged with `origin/main` `8be0e79`)

## Root Cause

Both `packages/worldgen/src/terrain/ground.ts` (`sampleSurface`) and `packages/sim/src/player/capsule.ts` (`createHeightFieldGround` -> `evalClearance`) previously evaluated capsule ground clearance against a single center tangent plane `(h + r - g) * nh - r` (`h0 + r * (1 / nh - 1)`), using finite-difference step `NORMAL_EPS_M = 0.5` (`> CAPSULE_RADIUS_M = 0.35`) in `ground.ts` and `0.05` in `capsule.ts`.

When approaching a convex river bank lip (`0 m/m` floodplain transitioning onto a `0.8 m/m` downward bank face):
1. The downhill forward difference sample at `s + 0.5` dropped into the bank face before the capsule reached the lip, tilting `nh` from `1.0` toward `0.78` while center ground `g` stayed at flat-top height.
2. Projecting a `0.35 m` radius against that tilted center tangent plane produced phantom negative clearance (`r * (nh - 1)` up to `-0.077 m`) behind the lip as if the sloped face extended upward above the plateau.
3. With `stepCapsule` projecting walk motion perpendicular to `groundNormal` (`dot0 <= 0`), `ground.ts` resolved the phantom penetration by lifting `h` upward (`~+1.6..2.0 cm`) and returning `hitNormal` at `t = 0` with negligible horizontal advance (`~7 cm/s` stall for ~4 s across the lip).
4. `ground.ts` also divided `-clearance / nh` unconditionally (unsafe on near-vertical hits where `nh -> 0`), tested bisection `hi`-side normals inconsistently on discontinuous walls (re-sampling `lo` outside the obstacle), and left `-EMBED_EPS_M <= clearance < -CONTACT_EPS_M` unresolved before `[0, tMax]` stepping.

## Changes

- **`packages/worldgen/src/terrain/ground.ts`:**
  - Replaced center-tangent-plane clearance (for above-ground contacts `h + radiusM > g`) with pointwise 3D distance from the height field to the capsule's bottom hemisphere (`Math.sqrt(dx^2 + dy^2 + (h + r - z)^2) - r`) and cylindrical side wall (`d - r` when `z >= h + r`, `nh = 0`), falling back to the center tangent plane only when deeply underground (`h + radiusM <= g`).
  - Uses cardinal finite-difference probes inside the hemisphere footprint (`gradEps = min(0.25, max(0.05, r * 0.7))`), tests the exact planar uphill tangent point `dTan` on sloped ground, and runs 4-step + 8-iteration golden-section corner refinement (`refineUphillContact`) when non-planar curvature exceeds `0.0003 m` (`CURVATURE_REFINE_M`) so smooth terrain stays at 5–6 samples/query while convex corners roll without lifting or dipping.
  - Updated `resolvePenetration` to lift vertically only when underground or on `nh >= 0.5`, pushing horizontally along `(ns, nu, nh)` on vertical/steep wall contacts without dividing by `nh`; resolves grazing negative clearance before sweeping; and reports the penetrating `hi`-side normal at bisection termination.
  - Factored `groundFromHeight` cleanly for deterministic synthetic tests while preserving `@arcward/worldgen`'s `src/index.ts` exports unchanged.
- **`packages/sim/src/player/capsule.ts`:**
  - Updated `createHeightFieldGround` (`evalClearance`) to use the same 3D bottom-hemisphere/cylinder clearance (`considerHemispherePoint`), zero-allocation radial golden-section refinement, and uphill rim slope-tangent check (`evalRadial`) so `0 -> 60 deg` concave ramps still report steep normals (`nh < MIN_WALKABLE_NORMAL_H`) while convex bank lips never lift or stall.
- **Tests:**
  - `packages/worldgen/src/terrain/ground.test.ts`: updated curved-terrain contact assertion to exact 3D sphere contact `zContact + 0.35 * (nh - 1)` and added `groundFromHeight` unit coverage for planar slopes, convex bank lips (`0 -> -0.8 m/m`), and vertical cliff walls (`nh === 0`).
  - `packages/sim/src/player/capsule.test.ts`: added `walks smoothly across a convex bank lip without rising or stalling` (`topH = 4`, `lipS = 2`, `-0.8 m/m` slope).
  - `packages/sim/src/player/system.test.ts`: added `walks smoothly across amber-reach convex bank lip without rising or stalling (issue #399)` (`amber-reach` small ring at `(10476000 + 33.5, 7875)`, `yaw = Math.PI`).

## Measurements (`amber-reach` small ring, `WATER_CAPTURE_DIR` `capture.test.ts`)

- **Before (`origin/main` `6b4c696`):**
  - `t=2s`: `ds = 2.565, h = 4.4962` -> `t=3s`: `ds = 2.709, h = 4.5017` -> `t=4s`: `ds = 2.794, h = 4.5071` -> `t=5s`: `ds = 2.863, h = 4.5117` -> `t=6s`: `ds = 2.950, h = 4.5074` (~4 s stall at ~7 cm/s, `+1.6 cm` climb)
  - `dry walk tick`: `flag off 0.4470 ms, flag on 0.4506 ms`; `tick median 0.4471 ms p99 1.7574 ms`
- **After (`ground.ts` + `capsule.ts`, on merged `8be0e79`):**
  - `t=2s`: `ds = 2.6848, du = -0.7950, h = 4.4953` (`2.800 m` = `1.40 m/s` on bank top) -> `t=4s`: `ds = 5.2397, du = -1.5515, h = 3.8034` (`+2.665 m` over 2 s down bank, `mode: walk`, `depthM: 0.3938`) -> `t=6s`: `mode: wade`, `t=12s`: `mode: swim`
  - `dry walk tick`: `flag off 0.5092 ms, flag on 0.5041 ms`; `tick median 0.4219 ms p99 1.9170 ms`
- **`@arcward/sim` hilly ground tick (`system.test.ts`):** `15.47 us` (budget `0.3 ms`)

## Round 2 (Copilot `PRRT_kwDOWKvz287BQWNT` outer-footprint fix)

- **`packages/worldgen/src/terrain/ground.ts`:** Set cardinal probe distance to `gradEps = max(MIN_GRAD_EPS_M, radiusM - 1e-4)` (`0.3499 m` for `r = 0.35`) and added a single outer-rim probe along normalized horizontal movement `(fwdS, fwdU)` on diagonal sweeps (with `refineUphillContact` when zero-gradient diagonal sweeps encounter `zFwd > g + CURVATURE_REFINE_M`) so both axial and diagonal vertical walls stop cleanly right at `radiusM` without slowing flat-ground walks.
- **`packages/sim/src/player/capsule.ts`:** Added outer-rim checks (`rOuter = max(0, radiusM - 1e-4)`) across the 8 `RIM_DIRS` and radial inward refinement (`refineDirection`) when zero-gradient sweeps encounter outer steps/walls.
- **Tests:** Added outside-radius vertical wall (`s = 2.6 -> 2.7` vs wall at `3.0`, stopping at `2.65`) and diagonal `45 deg` vertical wall approach assertions in `ground.test.ts` and `capsule.test.ts`.
- **Latest Measurements (`amber-reach` `capture.test.ts` on `task-3425`):** `t=2s ds=2.6848, du=-0.7950, h=4.4953 -> t=4s ds=5.2406, du=-1.5518, h=3.8032`; `dry walk tick` `flag off 0.4739 ms, flag on 0.4694 ms`; `tick median 0.4150 ms p99 1.7195 ms`; `hilly ground` (`system.test.ts`) `18.43 us`.

## Checks

- `biome check` (`ground.ts`, `ground.test.ts`, `capsule.ts`, `capsule.test.ts`, `system.test.ts`): PASS (`0` errors)
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen exec vitest run src/terrain/ground.test.ts`: PASS (`6/6`)
- `pnpm --filter @arcward/sim exec vitest run src/player/`: PASS (`3/3` files, `30/30` tests)
- `WATER_CAPTURE_DIR=... pnpm --filter @arcward/sim exec vitest run src/water/capture.test.ts`: PASS (`1/1`)
- `pnpm check`: PASS (`9/9` turbo tasks in `1m2.005s`: `@arcward/worldgen` `38/39` files `112/113` tests (`1` `picture.test.ts` env-gated skip), `@arcward/sim` `14/15` files `89/90` tests (`1` `capture.test.ts` env-gated skip, verified directly above), `@arcward/web` `19/19` (`120/120`) + copy-mode `6/6` (`43/43`))

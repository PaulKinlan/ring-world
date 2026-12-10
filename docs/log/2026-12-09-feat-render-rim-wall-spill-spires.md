# 2026-12-09 — Niven Ringworld 1,600 km Rim-Wall Containment Buttresses & Spill-Mountain Spires (`RimSpiresPass`)

- **Agent:** `[antigravity auto]` (`render-sky`)
- **Branch:** `antigravity/feat-render-rim-wall-spill-spires`
- **Refs:** `#736` (render visual milestones & Metal 3 frame budget)
- **Feature Flag:** `?flags=rim-spires` (`PASS_ORDER.groundcover + 18 = 258`, strictly after terrain/horizon-skirt/trees/models/groundcover/inscriptions and strictly before `sky` `260` / `sceneCopy` `270` / `reflections` `275` / `water` `280` / `atmosphere` `300`; auto-discovered via `packages/render/src/frame/passes.ts` with `0` edits to `index.ts` or `public.ts`)

## Summary

Implemented `RimSpiresPass` — Niven's Ringworld 1,600 km rim-wall containment buttresses, jagged dredged spill-mountain spires, and sunlit stratospheric cloud-shelf caps rising along both spinward (`+W/2`) and antispinward (`-W/2`) edge walls on open Ringworld habitats (`ends !== 'caps'`, `rimWallHeightM > 0`), with strict `0`-draw fast-skip on O'Neill capped cylinders (`ends === 'caps'`), rings without rim walls, underground cameras (`cam.h < camGroundH - 12 m`), or disabled state.

## Owned Files (`7` total)

1. `packages/render/src/rim-spires/placement.ts` — World-anchored multi-scale sector grid scaling continuously with `rimWallHeightM` (from `1 km` orbital walls up to `1,600 km` Niven Great Ring walls) with wrap-safe `floorMod`/`deltaAlong` continuity across `s = 0 / C`, `RIM_SPIRES_MAX_INSTANCES = 128` (`64 B` stride, `16` floats/instance), proper `180°` planar rotation (`sideSign = ±1`, `det = +1`) preserving outward CW winding on both `+W/2` and `-W/2` walls, airless cloud-shelf suppression (`atmosphere.density <= 0.04 -> cloudShelfFrac = 0`), `rimSpiresSkipReason` (`cylinder-capped` / `no-rim-wall` / `underground` / `none`), and zero-alloc `packRimSpiresInto` via reusable `RimSpiresPackScratch` + `RimSpiresPackResult`.
2. `packages/render/src/rim-spires/mesh.ts` — Deterministic `buildRimSpireMesh()` (`0` `Math.random()`, strictly outward-CW winding, `32 B` vertex stride, `uint32` indices): overlapping continuous scrith containment wall curtain (`x = [-0.56, +0.56]`, `z = [-0.08, 1.00]`) with beveled sunlit rim crest lip, 3 tapered containment buttress piers, 3 horizontal megastructure tension collar bands, central + twin flanking jagged dredged spill-mountain alpine spires with lower basalt talus & upper crag facets, and dual stacked lenticular stratospheric cloud-shelf caps.
3. `packages/render/src/rim-spires/rim-spires.wgsl` — Conditional `shader-f16` packed varyings (`rs_f16`/`rs_v2..rs_v4` with pure-`f32` fallback), `CYLINDER_MATH_WGSL` (`sincSafe`) curved Ringworld tangent & normal transform so distant rim walls curve up cleanly into the Ringworld arch, slow stratospheric cloud-shelf drift strictly gated on `motionScale` (`0.0` under `prefers-reduced-motion` -> `0`-px freeze) and off-screen vertex collapse on airless rings, alpine snowline & metallic scrith collar glints (analytic `h8 = h4 * h4`, `0` `pow()`), bounded rational aerial-perspective horizon haze (`od / (1 + od)`), `0` `dpdx`/`dpdy`/`fwidth`/barriers, guarded `inverseSqrt(max(..., 1e-12))`.
4. `packages/render/src/rim-spires/pass.ts` — `RimSpiresPass` (`order = 258`, `flag = 'rim-spires'`), conditional `shader-f16` (`device.features?.has('shader-f16')`), hardened `#initToken`/`#destroyed` preemption before & after buffer allocation + `try/catch` OOM buffer cleanup, underground `0`-draw fast-skip via `DEFAULT_RIM_SPIRES_GROUND_SAMPLER = syntheticHeightRaw`, `cylinder-capped` `0`-draw fast-skip, single coalesced instanced draw (`shared?.hasDepth && shared.hasReadOnlyDepth !== true && hifiCtx.prepassRan !== true`) with 5-arg `applySharedColorViewport` on both coalesced and standalone passes, nested `try/finally { pass?.end(); }` attachment clearing, idempotent `destroy()`, positive-wrapped `animTime`, and zero per-frame heap allocations in `encode()`.
5. `packages/render/src/rim-spires/pass.test.ts` — Node unit tests covering flag-gated discovery, order `258`, outward-CW mesh & VRAM checks, O'Neill `cylinder-capped` & underground `0`-draw skips, `s = 0 / C` wrap parity, airless cloud suppression, 1,600 km Niven Great Ring multi-scale sanity, WGSL invariants (`f16`/`f32`, `CYLINDER_MATH_WGSL`, zero `pow`/derivatives/barriers), `#initToken` preemption & OOM cleanup, coalescing & read-only depth fallback, and Rule-9 `measureBudget` CPU packing budget (`10x` cap `< 2.0 ms`).
6. `packages/render/src/rim-spires/pass.browser.test.ts` — Real WebGPU Metal 3 browser tests covering auto-discovery, underground & O'Neill `cylinder-capped` `0`-draw fast-skips, 1 coalesced instanced draw on both spinward (`+W/2`) and antispinward (`-W/2`) rim walls, stratospheric cloud-shelf animation vs exact `0`-px `reducedMotion` freeze, full 1,600 km Niven Great Ring scale rendering, reversed-Z foreground depth occlusion (`0` leaked pixels), `f32` + `shader-f16` compilation, and `1920x1080 high` `timestamp-query` GPU timing (`isSoftwareWebGpuAdapter` cap `isSoftware ? 25.0 : 0.6`, zero software skips).
7. `docs/log/2026-12-09-feat-render-rim-wall-spill-spires.md` — This session log.

## Measured Performance & Verification

| Check | Command | Result |
| --- | --- | --- |
| Biome | `pnpm exec biome check packages/render/src/rim-spires/` | PASS (`5` files, `0` issues) |
| Typecheck | `pnpm --filter @arcward/render exec tsc --noEmit` | PASS (`0` errors) |
| Node unit + CPU budget | `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/rim-spires/` | PASS (`5/5`): `packRimSpiresInto` **`0.0516 ms`** (`normalised=0.0516`, `factor=1.00`, Rule-9 `10x` cap `2.0 ms`, real budget `0.20 ms`) |
| Metal 3 WebGPU browser + GPU budget | `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/rim-spires/pass.browser.test.ts` | PASS (`3/3`): `f16=true`, `sw=false`, `drawn=50`, `calls=1`, **`1920x1080 high p50=0.1013 ms p95=0.9162 ms`** (`n=16`, `<= 0.15 ms` budget, `< 0.6 ms` HW / `25.0 ms` SW cap, `0` WebGPU validation errors, `0`-px `reducedMotion` freeze, `0`-px depth leak, spinward + antispinward + 1,600 km Great Ring + O'Neill skip all PASS) |
| Repo invariants | `node --experimental-strip-types tools/check/src/cli.ts` | PASS (`repo checks passed`, all 15 checks) |
| Web production build | `pnpm --filter @arcward/web run build` | Verified post-rebase |

## Unfinished / Follow-ups

- None for this standalone flag-gated pass. Can be referenced in a Flag Hub preset (`?flags=rim-spires`) once merged.

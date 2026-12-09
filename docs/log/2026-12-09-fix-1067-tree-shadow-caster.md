# 2026-12-09 — Register `TreePass` with `CascadeShadowPart` for live forest CSM shadows (#1067)

**Tool / model:** Antigravity (`gemini-4-neon`)

## What was found
During Priority #0 visual auditing (`#736`), `registerShadowCaster(...)` (`packages/render/src/shadows/casters.ts`) had zero production callers across the workspace, leaving `CascadeShadowPart` (`4` cascades, `1200 m` hero / `2` cascades, `400 m` laptop) completely empty in live scenes — forests cast zero shadows onto sunlit meadows, hills, or neighboring foliage.

## What changed
- **`packages/render/src/trees/shadow-cull.wgsl`:** Added 4-stage GPU per-cascade sun-aligned cylinder culling & compaction (`csShadowClear`, `csShadowCount`, `csShadowPrefix`, `csShadowScatter`) across `MAX_CASCADES (4) x MAX_TREE_VARIANTS (64) = 256` buckets, emitting `DrawIndexedIndirectArgs` with full `lod0` mesh on Cascade 0 (crisp near-field frond/branch silhouettes) and simplified `lod1` mesh on Cascades 1–3 (`lod0` fallback when `lod1IndexCount == 0`), plus gentle rank thinning (`SHADOW_FAR_CASCADE_MAX_RANK = 0.6`) on the furthest hero cascade (Cascade 3, `~1.2 km`).
- **`packages/render/src/trees/shadow-draw.wgsl`:** Added depth-only (`fragment: undefined`) instanced vertex shader prepended with `SHADOW_CASTER_WGSL` (`shadowCasterClip`) and `CYLINDER_MATH_WGSL`, matching `trees.wgsl` placement, yaw, and primary/secondary wind sway at 2× hardware depth-only rasterization rate.
- **`packages/render/src/trees/shadow-caster.ts`:** Implemented `TreeShadowCaster` (`ShadowCaster`) with pure-TS `tileCascadeOverlapMask(...)` (testing all resident plant tiles, including behind-camera tiles casting forward into view, against each cascade's sun-aligned cylinder with zero per-frame allocations).
- **`packages/render/src/trees/residency.ts`:** Exposed `PlantTilePool.slots` for zero-allocation iteration over occupied tiles.
- **`packages/render/src/trees/pass.ts`:** Created and registered `TreeShadowCaster` via `registerShadowCaster(device, ...)` in `TreePass.init()` (with leak-proof sequential teardown on OOM/race), synced pending mesh uploads/variant tables in `#syncForShadow(ctx)`, and cleanly unregistered + destroyed all shadow GPU buffers in `TreePass.destroy()`.
- **`packages/render/src/trees/{shadow-caster.test,lifecycle.test,pass.browser.test}.ts`:** Added Node overlap-mask tests, OOM/registration lifecycle assertions, and real WebGPU `TreePass` + `CascadeShadowPart` -> `shadowAt(...)` shadow-casting verification.

## Measurements (real Apple Metal 3, `1920×1080 high`, 13 M1.5 flags incl. `render-trees` + `render-ground-cover` + `render-shadows`, `0` errors)
- `great-noon-walk`: `gpu.shadows` **`0.681 ms` p50** (`TOTAL 5.170 ms`)
- `ref-from-the-ridge`: `gpu.shadows` **`0.341 ms` p50** (`TOTAL 4.724 ms`)
- `ref-into-the-ground`: `gpu.shadows` **`1.154 ms` p50** (`TOTAL 7.016 ms`)
- Visual verification on `amber-hollow` (`t=0.43`, `t=0.32`) and `kulnon-berosrus/ba-bil` (`1440×900 high`, full 16-flag M1.5): real tree canopy & palm-frond shadows stretch across sunlit meadows (including from behind-camera trees) and ground every hillside tree in `kulnon-berosrus`.

## What was checked
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`351` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/`: **6/6** files, **32/32** tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts`: **1/1** file, **8/8** tests PASS
- `pnpm bench --visual --hardware`: **4/4** PASS

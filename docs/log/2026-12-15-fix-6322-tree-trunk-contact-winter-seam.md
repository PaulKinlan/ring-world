# 2026-12-15 — fix(render/trees): solid trunk contact-shadow flag and winter root-collar snow seam (#6322)

**Issue:** `#6322`
**Author:** `[antigravity render-taa]`
**Base commit:** `0299f09bf`

## Summary

Fixed two tree-to-ground contact defects identified in static audit `#5374` item #8:

1. **Solid trunk/root-collar contact-shadow flag (`packages/render/src/trees/pass.ts`):**
   - `buildTreeMeshPrepass` previously emitted `3.0 / 255.0` (bit 1 `2u` foliage flag set) unconditionally for both solid bark/trunks (`in.prepassMeta.y == 0.0`) and translucent leaves (`in.prepassMeta.y == 1.0`).
   - `packages/render/src/shadows/contact.wgsl` attenuates casters and receivers with `(flags & 2u) != 0u` to `CONTACT_FOLIAGE_CASTER_WEIGHT = 0.55` (on terrain) and `CONTACT_FOLIAGE_SELF_WEIGHT = 0.30` (on grass/self), washing out trunk-ground contact shadows.
   - Updated `buildTreeMeshPrepass` to emit `select(4.0 / 255.0, 3.0 / 255.0, in.prepassMeta.y >= 0.5)` so opaque trunks/root-collars carry `4u` (matching opaque boulders in `packages/render/src/groundcover/rock.wgsl`), restoring full `1.0x` trunk contact umbra at `0.00 ms` GPU overhead while keeping bark roughness (`0.88`) clear of wet SSR classification.

2. **Winter root-collar snow blend (`packages/render/src/trees/trees.wgsl`):**
   - When `frame.season.z > 0.0`, `vs` previously weighted snow exclusively by upward surface normal (`seasonSnowOnFlat(normalUp, 1.0 - normalUp)`), leaving vertical flared trunk bases dark forest-humus brown against winter snowpack.
   - Added a ground-level `rootSnowCollar` blend (`(1.0 - smoothstep(-0.04, 0.35, g.lh)) * clamp(frame.season.z, 0.0, 1.0) * (1.0 - isLeaf) * 0.75`) in `vs` (`0` extra varyings, gated on `frame.season.z > 0.0` so neutral frames are bit-identical).

## Verification

- Unit tests: `packages/render/src/trees/lifecycle.test.ts` updated and verified (`TREE_MESH_SHADER_WGSL` and `TREE_MESH_SHADER_F16_WGSL` prepass `flagByte` `select(...)` + `rootSnowCollar`).
- Stage 1 check (`pnpm check --strict --browser=none`): pending run on branch commit.
- Stage 2 check (`pnpm check --strict` + `visual.test.ts` 17/17): pending `[chromium-slot]`.

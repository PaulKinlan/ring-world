# 2026-12-11 — `#5228` High-detail procedural fauna meshes v2 (`render-fauna-meshes-v2`)

**Tool / model:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
**Issue:** `#5228` (`Closes #5228`)
**Branch:** `antigravity/feat-5228-fauna-meshes-v2`
**Owns:** `packages/render/src/fauna/{types.ts,meshes.ts,fauna.test.ts}`

## What changed

1. **12-float v2 vertex & multi-LOD atlas contract (`packages/render/src/fauna/types.ts`):**
   - Extended `FAUNA_VERTEX_FLOATS` from `8` to `12` (`FAUNA_VERTEX_BYTES = 48`):
     - `@location(0) posTone` (offset `0`): `(x, y, z, tone [0..1])`
     - `@location(1) normPart` (offset `16`): `(nx, ny, nz, partId [0..5])`
     - `@location(2) uvAoMat` (offset `32`): `(u [0..1], v [0..1], ao [0..1], materialId [0..7])`
   - Preserved 100% backwards compatibility with unmodified `pass.ts` / `fauna.wgsl` (`pass.ts` derives `arrayStride: FAUNA_VERTEX_BYTES` dynamically while reading locations `0..1` at offsets `0` and `16`), so `#5228` lands cleanly ahead of `#5229` (`render-fauna-shader-v2`) and `#5230` (`render-fauna-glb-override`).
   - Exported `FAUNA_MATERIAL_ID` (`body: 0, belly: 1, crest: 2, eye: 3, horn: 4, membrane: 5, emissive: 6, trim: 7`), `FaunaMaterialName`, `FaunaMaterialId`, `FAUNA_LOD_COUNT = 3`, `FaunaLodLevel = 0 | 1 | 2`, `FAUNA_LOD_DISTANCES_M = [35, 90]`, optional `FaunaMeshRange.lod`, and `FaunaMeshAtlas.lodRanges` (`5 plans × 3 LODs`, with `ranges[p] === lodRanges[p][0]`).
2. **Welded smooth-normal organic mesh builder & 5 redesigned body plans (`packages/render/src/fauna/meshes.ts`):**
   - Replaced flat-shaded 6-sided faceted primitives with `SculptMeshBuilder`: Catmull-Rom spline-resampled tubes with parallel-transport frames, asymmetric dorsal/ventral superellipse cross-sections, dome caps, sculpted ellipsoids, cambered airfoil foils, crease-angle (`~50°` organic / `~32°` hard-surface) area-weighted smooth normal welding, sky-hemisphere + joint/crevice vertex AO baking, and exact `groundMinZ` grounding.
   - Rebuilt all 5 species across 3 LODs (`LOD0`, `LOD1`, `LOD2`), preserving all vertex-shader `partId` (`0..5`) animation contracts:
     - **Grazer (`plan 0`):** S-curved antelope/deer spine, muscular haunches and shoulders, arched neck with mane ridge, sculpted muzzle/jaw, dark glossy eyes + brow ridges, flared leaf ears, curved lyre horns with rings, articulated 4-segment legs with vertical grounded hooves (`minZ = 0.0000`), and tufted tail.
     - **Glider (`plan 1`):** Streamlined manta-raptor fuselage, hooked beak and glossy eyes, cambered swept airfoils with feathered trailing tips and translucent membrane edges, dorsal crest, and fanned tail plumes.
     - **Shoaler (`plan 2`):** Tear-drop hydrodynamic body with muscular lateral keel, recessed gill plates, sculpted mouth and glossy lateral eyes, sweeping translucent dorsal/pectoral/pelvic fins, and deeply forked caudal fin.
     - **Burrower (`plan 3`):** Segmented armoured terrestrial carapace with overlapping dorsal plates and recessed luminous seams, tucked beetle/pangolin head with dark mandibles, 6 articulated multi-segment legs with digging claws (`minZ = 0.0000`), and armoured tail plates.
     - **Construct (`plan 4`):** Cohesive beveled ovoid surveyor chassis with recessed concave glass visor housing a glowing optic core, equatorial chamfered trim ring, integrated coaxial neck collar (`part 0`) overlapping the centered rotating sensor turret (`part 1`) at `(x = 0, y = 0)` with zero gap/wobble, two articulated stabilizer arms (`part 2`/`part 3`), and a rear thruster nacelle/fin (`part 5`) — zero floating parts.
3. **Unit test coverage (`packages/render/src/fauna/fauna.test.ts`):**
   - Verified all `15` meshes (`5 body plans × 3 LODs`) for 12-float vertex finiteness, attribute bounds (`u, v, ao ∈ [0, 1]`, integer `partId ∈ 0..5` and `materialId ∈ 0..7`), unit smooth normals, outward CW winding (`dot(e1×e2, n) > 0` on all 3 corners), welded vertex sharing (`uniqueVerts < indexCount`), per-LOD triangle budgets and strict monotonicity (`LOD0 > LOD1 > LOD2`), grounded `minZ = 0` on `grazer` and `burrower`, zero disconnected floating parts (every `partId > 0` AABB overlaps the torso `partId === 0` AABB), baked AO contrast (`minAo < 0.75`, `maxAo > 0.90`), and multi-material coverage (`>= 4` materials per LOD0 species).
   - Relaxed `syncPipelineCalls` assertion to `toBeGreaterThanOrEqual(1)` so `#5229`'s added contact-shadow pipeline (`body + shadow`) does not need to touch `fauna.test.ts`.

## Measurements

Measured with `node --experimental-strip-types` calling `buildAllFaunaMeshes()` (total build time: `31.6 ms`; total atlas VRAM across all 15 meshes: `696.2 KiB` for `11,604` welded vertices and `12,993` triangles):

| Species | LOD0 tris / verts | LOD1 tris / verts | LOD2 tris / verts | Bad winding | `minZ` (LOD0..2) | LOD0 AO range | LOD0 materials | Floating parts |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `grazer` | `2,348` / `1,704` | `456` / `485` | `135` / `230` | `0` | `0.0000` | `[0.26, 1.00]` | `6` | `0` |
| `glider` | `1,336` / `949` | `466` / `418` | `234` / `281` | `0` | `-0.0901` | `[0.29, 1.00]` | `6` | `0` |
| `shoaler` | `1,386` / `1,021` | `482` / `406` | `213` / `211` | `0` | `-0.2300` | `[0.32, 1.00]` | `5` | `0` |
| `burrower` | `2,178` / `2,202` | `528` / `702` | `153` / `229` | `0` | `0.0000` | `[0.27, 1.00]` | `7` | `0` |
| `construct` | `2,370` / `1,822` | `546` / `702` | `162` / `242` | `0` | `0.2680` | `[0.23, 1.00]` | `5` | `0` |

## Checks run

- `pnpm --filter @arcward/render lint` (`biome check .`) — PASS (`0` warnings across `1,219` files)
- `pnpm --filter @arcward/render typecheck` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/fauna/fauna.test.ts src/fauna/pass.test.ts src/fauna/wasm.test.ts` — PASS (`3/3` files, `18/18` tests in `786 ms`; `fauna.test.ts` `9/9` in `108 ms`)
- `pnpm check --browser=none` — PASS (`47 s`, `19/19` repo checks, `0 cached, 7 total`: `@arcward/render` + `@arcward/web` `347/347` files / `2,077/2,077` tests)
- Chromium/WebGPU `pass.browser.test.ts` & uncached `TURBO_FORCE=true pnpm check --strict` — queued for `[chromium-slot]` turn (close-up Metal 3 workbench PNGs will be captured once `#5227` `fauna.html` lands or during the `[chromium-slot]` turn).

# 2026-12-12 — Fix #5487: Solid, detailed megastructure ring rim edge

**Issue:** #5487
**PR:** #5491
**Author:** Antigravity (Gemini)
**Branch:** `antigravity/fix-5487-rim-edge-detail`

## Problem

From Paul's live rim-edge screenshot:
1. At the rim boundary (`|u| -> ±widthM/2`), elevated terrain (e.g. snowy rim spill mountains up to `3,112 m`) terminated as a jagged, paper-thin single-sided shell (`cullMode: 'back'`, `skirtDepthM = max(4, edgeM * 0.04)`), exposing hollow underside space and hanging skirt scraps beneath the snow lip.
2. The outer rim-edge slab / vertical face had zero physical slab thickness, bedrock strata, structural vertical ribs/buttresses, weathered hull-plate panels, recessed service ledges, chamfered parapet coping, or solid underside keel closure, and `OverviewSkirtPass` pinched vertices clamped beyond `±widthM/2` into a bright featureless ribbon.

## Changes

- **`packages/render/src/terrain/terrain.wgsl`**:
  - Extended true rim-boundary skirts (`isNorthRimSkirt` / `isSouthRimSkirt`) all the way from the exact CDLOD-morphed terrain crest `h(s, ±W/2)` down to the megastructure foundation keel `-rimSlabDepthM` (`clamp(widthM * 0.0025, 220, 1400)` m), closing the hollow gap vertex-for-vertex with zero T-junctions.
  - Added `@location(7) rimState` (`rimFaceSign`, `finalH`, `crestH`, `rimSlabDepthM`) and uniform-safe `evalTerrainRimFace(...)` (skipped uniformly on all interior terrain pixels via `abs(in.rimState.x) > 0.0001`): alpine snow/frost cornice lip, stratified retaining bedrock cliff with horizontal bedding planes and vertical fissures, chamfered retaining coping collar, weathered titanium-slate megastructure alloy wall with 256 m beveled primary buttresses, 64 m vertical stiffener ribs, 96 m horizontal girder courses & recessed service galleries (with sparse warm maintenance bay slits), 32 m × 24 m staggered plates with expansion seams, arch-shine cool ambient bounce, and darkened lower keel transition.
- **`packages/render/src/terrain/rim-edge.ts` & `packages/render/src/terrain/rim-edge.wgsl`**:
  - Added `RimEdgeRenderer` (one indexed draw call per visible rim side, 9-point closed CW-outward 3D profile across 192 exponential `s`-segments, zero per-frame allocations): chamfered outer parapet coping deck, 45° beveled upper armor shoulder, upper armored bulkhead, stepped projecting service gantry shelf, heavy lower foundation bulkhead, 45° chamfered lower keel chin, and solid ribbed underside hull deck extending inward beneath `-rimSlabDepthM` to close the underside from every viewing angle.
  - Visibility-culled cleanly to the rim-mountain zone (`distToRim <= min(280_000, max(halfW * 0.28, 3_500))`) so interior ring gameplay pays `0` draw calls / `0.000 ms` GPU cost; supports all ring classes (`small`, `bishop`, `tuned`, `orbital`, `great`) and O'Neill cylinders (`ends: 'caps'`, including Option B window strip cutouts).
- **`packages/render/src/terrain/pass.ts` & `packages/render/src/terrain/spec-constants.ts`**:
  - Wired `RimEdgeRenderer` into `TerrainPass` (`init`, `#prepareDraws`, `prepass`, `encode`, `destroy`), added outward `rimFaceSign` normals to `PrepassVOut`/`PrepassFarVOut`, extended `#lookupTileHeightBounds` `minH` down to `-computeRimSlabDepthM(widthM)` for rim-touching tiles so frustum culling never drops lower rim walls, and extracted pure specialization-constant builders to `spec-constants.ts` (reducing `terrain/pass.ts` from `3883` to `3808` LOC, well under the `3883` cap).
- **`packages/render/src/horizon-skirt/skirt.wgsl`**:
  - Replaced pinched bright snow-colored rim overflow vertices beyond `u = ±widthM/2` with a clean keel drop (`-rimSlabDepthM`) and matching weathered megastructure rim-edge shading & outward prepass normals, tapering seamlessly onto `h = 0` into the sky arch across `edgeT`.
- **`packages/render/src/hull/hull.wgsl`**:
  - Upgraded the rim-wall outer face shading in `hullBackground` with box-filtered 256 m primary buttresses, 64 m vertical stiffener ribs, 96 m recessed service bands, 40 m horizontal courses, per-plate tonal variation, darkened keel root, and chamfered parapet lip glint.
- **Regression tests**:
  - `packages/render/src/terrain/rim-edge.test.ts` (Node): slab dimensions across all 7 presets (`small`..`great` + O'Neill cylinders), CW-outward normal proof on every North & South profile quad, float64 Great Ring precision, O'Neill Option B bands, OOM/destroy cleanup & interior culling, and WGSL wiring assertions.
  - `packages/render/src/terrain/rim-edge.browser.test.ts` (WebGPU): compiles all modified rim-edge shaders with zero WGSL errors and verifies solid non-hollow rendering both from the outer rim side and looking up from underneath `-slabDepthM`.

## Measurements (Apple Metal 3, `1280x720`, `quality=high`, `/r/amber-hollow?class=small&t=0.38`)

Captured via Playwright Chromium on `apple · metal-3` (`timestamps: true`) at `ts0=3136` (`peakH = 3112.0 m`, `halfW = 152,043 m`):

| View | Metric | Before (`origin/main` `0a75563ee`) | After (this PR) | Notes |
| --- | --- | --- | --- | --- |
| Hero Rim Edge (`u = halfW + 650 m, h = 2992 m`) | `gpu.terrain` p50 / p95 | `1.863 ms` / `3.694 ms` | `2.418 ms` / `3.358 ms` | Solid 3.8 km cliff + 3D fascia; p95 improved (`-0.34 ms`) |
| Hero Rim Edge (`u = halfW + 650 m, h = 2992 m`) | `gpu.prepass` p50 / p95 | `0.813 ms` / `1.278 ms` | `0.844 ms` / `1.278 ms` | Equal p95 (`+0.03 ms` p50) |
| Hero Rim Edge (`u = halfW + 650 m, h = 2992 m`) | `gpuSum` p50 / p95 | `4.978 ms` / `10.511 ms` | `5.908 ms` / `9.151 ms` | Well inside 60 fps (`16.67 ms`) budget (`-1.36 ms` p95) |
| Outer Keel (`u = halfW + 520 m, h = -180 m`) | `gpu.terrain` p50 / p95 | `1.017 ms` / `3.002 ms` | `3.109 ms` / `3.249 ms` | Before was empty black void; after fills screen with 3D fascia + wall |
| Outer Keel (`u = halfW + 520 m, h = -180 m`) | `gpu.prepass` p50 / p95 | `0.471 ms` / `1.030 ms` | `0.889 ms` / `0.968 ms` | Lower p95 (`-0.06 ms`) |
| Outer Keel (`u = halfW + 520 m, h = -180 m`) | `gpuSum` p50 / p95 | `3.396 ms` / `7.803 ms` | `8.209 ms` / `10.922 ms` | Solid full-screen megastructure view, well inside 16.67 ms budget |
| Ring Interior (`distToRim > visRadiusM`) | `RimEdgeRenderer` | N/A | `0` draws / `0.000 ms` | Zero overhead away from rim edges |

## Verification

- `pnpm -F @arcward/render exec vitest run src/terrain/rim-edge.test.ts src/terrain/rim-edge.browser.test.ts src/terrain/pass-lifecycle.test.ts src/horizon-skirt/geometry.test.ts src/hull/hull.test.ts`: 58/58 passed (`2.87 s`; WebGPU `rim-edge.browser.test.ts` `233 ms`).
- `CI=true pnpm check`: recorded on PR `#5491` once complete.

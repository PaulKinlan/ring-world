# 2026-12-13 — `feat-w43-smooth-artifacts-and-landmarks` (#5856)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-5856-smooth-artifacts-and-landmarks`
- **Issue:** `#5856` (Wave 43-B2)
- **PR:** `#5858` (`https://github.com/PaulKinlan/ring-world/pull/5858`)

## Plan & Baseline

1. Upgrade `packages/render/src/artifacts/types.ts` procedural artifact mesh (part `0` hull, part `1` chime/crown tubes, part `2` collar/lip) from 6-sided flat frustums to 16–20-segment smooth Bézier-lathed profiles with indexed shared vertices, angle-weighted smooth normals across curved surfaces, and sharp intentional creases across horizontal rim/shoulder lips.
2. Upgrade `packages/render/src/hero-landmarks/meshes.ts` Builder Obelisk Monolith, Transit Portal Arch, and Waypoint Beacon Spire to indexed smooth-shaded / chamfered-bevel geometry (fluted beveled monolith shafts, smooth 24-segment arch aperture, curved lantern dome) preserving outward CW winding, `-2.0 m` ground embed, `< 128 KiB` static + instance VRAM budget, and Metal 3 pass budgets.

## Work Done

- **`packages/render/src/artifacts/lathe.ts` (`508` LOC):** Added shared smooth procedural geometry builder (`SmoothMeshBuilder` with strict outward-CW winding enforcement `dot(cross(B - A, C - A), hint) > 0`, corner-angle-weighted normal accumulation within crease-angle threshold, and vertex welding by `(rawIndex, quantNormal)`), `sampleBezierProfile`, `addLatheSurface` (closed azimuthal seams, `hardBreak` / `creaseEnd` lip creases, pole/cap handling), and `addChamferedPrismZ` (beveled top/bottom tiers + optional radial fluting).
- **`packages/render/src/artifacts/types.ts` (`buildArtifactMesh()`):** Replaced 6-sided flat frustums (which previously had inward-facing winding) with smooth 20-segment cubic Bézier-lathed Part `0` hull (`z in [0, 1.18]`), 20-segment turned waist ring + overhanging curved lip collar & domed cap Part `2` (`z in [0.91, 1.48]`), and 4 smooth 12-segment cylindrical curved-tip spires/chimes Part `1` (`z in [0.64, 1.98]`), keeping `ARTIFACT_VERTEX_FLOATS = 8` stride and `Uint16Array` indices (`< 65,535`).
- **`packages/render/src/hero-landmarks/meshes.ts`:** Rebuilt all 3 archetypes with `SmoothMeshBuilder` (Archetype `0`: stepped chamfered basalt plinths, fluted beveled monolith shafts, turned alloy collars, luminous teardrop crystal; Archetype `1`: twin chamfered piers, metallic caps, and 24-segment 8-point chamfered-bevel portal arch ring with luminous conduit band; Archetype `2`: 12-sided beveled terrace plinth, 16-segment Bézier core tower, 3 chamfered buttress fins, 16-segment gallery deck, curved mast + cross-ring, and 16-segment luminous lantern dome).
- **`packages/render/src/artifacts/pass.test.ts` & `packages/render/src/hero-landmarks/pass.test.ts`:** Updated geometry tests to assert indexed vertex welding (`indexCount > vertexCount * 2` for artifacts, `> vertexCount * 1.5` for hero landmarks), unit normals across all 3 triangle corners, and strict outward-CW agreement (`dot(cross(AB, AC), cornerNorm) / fLen > 0.65`) within the `< 128 KiB` VRAM limit.

## Geometry & VRAM Measurements

| Mesh | Baseline (`75f89b02b`) | Upgraded Smooth (`#5858`) | Notes |
| --- | --- | --- | --- |
| Artifacts (`buildArtifactMesh`) | `198` verts, `288` indices (`96` tris), `6,912` B (`6,336` B V + `576` B I) | `1,002` verts, `4,680` indices (`1,560` tris), `41,424` B (`32,064` B V + `9,360` B I) | **16.25x** triangle detail; `Uint16` limit `65,535` safe |
| Hero Landmarks (`buildAllHeroLandmarkMeshes`) | `2,040` verts, `2,040` indices (`680` tris: `232`/`216`/`232`), `77,536` B total static + 64-inst VRAM | `2,537` verts, `7,824` indices (`2,608` tris: `896`/`768`/`944`), `116,576` B (`81,184` B V + `31,296` B I + `4,096` B inst) | **3.84x** triangle detail for `1.24x` vertices; **`14,496` B** headroom under `131,072` B (`128 KiB`) |

## Off-GPU & Apple Metal 3 Verification

- `biome check` on all 5 touched `.ts` files passed (`Checked 5 files in 12ms`, 0 errors / 0 warnings).
- `pnpm --filter @arcward/render exec vitest run --project node src/artifacts/pass.test.ts src/hero-landmarks/pass.test.ts`: `2/2` files, `15/15` tests passed (`packVisibleArtifactsInto(96 -> 64) = 0.01045 ms/frame`; `[hero-landmarks] CPU pack: ms=0.0673 normalised=0.0644`).
- **Apple Metal 3 (`@arcward/render:test:browser` `src/artifacts/pass.browser.test.ts` + `src/hero-landmarks/pass.browser.test.ts` — `2/2` files, `8/8` tests passed in `1.41 s`, `0` WebGPU errors):**
  - `ArtifactsPass` (`3/3` in `62 ms`): `f16=true`, `showcaseRgb=213326`, `frozenDiff=0`, `optionBFiltered=2`, `occRgb=0`; worst-case **64 instances** `best=0.100 ms`, `norm=0.100 ms` (`factor=1.00`, `sw=false`, cap `3 ms`, target `< 0.30 ms`).
  - `HeroLandmarksPass` (`5/5` in `241 ms`, 1080p high): `gpu.hero-landmarks` (`f16=true`, `sw=false`, `drawn=17`, `calls=6`): **`p50=0.0665 ms`**, **`p95=0.0697 ms`** (`n=16`, strictly `< 0.25 ms` budget).
- Full `pnpm check --strict` (after syncing `origin/main` `2ad964969`) recorded on `PR #5858`.

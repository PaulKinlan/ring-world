# Wave 44-B: 3D Articulated Explorer Suit (.glb) with Colour-Free PBR Relief & 120 m Billboard LOD (#5874)

- **Date:** 2026-12-13
- **Issue:** `#5874`
- **Owner:** `@render-post` (`[antigravity gemini-4-hydrogen]`)
- **Design refs:** [Design 71](../design/71-offline-nano-banana-pbr-asset-forge.md), [Design 74](../design/74-logic-bench-runner-and-organic-geometry.md)

## Implemented Architecture

1. **Wave 44-A Sculpted Explorer Suit Recipe (`tools/models/src/recipes/`):**
   - `explorer-suit-parts.ts`: authored 18 anatomical sub-meshes with semantic bone IDs `0..11` (pelvis, torso, helmet + recessed curved visor, collar, backpack + twin thrusters + beacon crystal, shoulder pauldrons, articulated upper/lower arms, thighs, shins + grounded expedition boots) using `meshSdfSurfaceNets`, `subdivideCatmullClark`, `subdivideLoop`, `taubinSmooth`, and `computeSculptCreaseNormals`.
   - `explorer-suit-relief.ts`: deterministic toroidal-seamless colour-free PBR relief plate generator (ballistic woven fabric + brushed titanium micro-panels) converted via `fauna-skin-codec.ts` into `512x512` BC5 KTX2 + `256x256` RGB8 PNG fallbacks (`seamRatioH=0.4085`, `seamRatioV=0.9319`, `crossEnergyRatio=0.8804`, `tiltMagnitude=0.0015`).
   - `explorer-suit.ts` + `explorer-suit.test.ts`: per-part QEM 3-LOD builder (`1942 / 888 / 148` tris, `1421` vertices, `52.1 KB` uncompressed runtime `.glb`, `38.9 KB` Meshopt GLB), `MODEL_VERTEX_LAYOUT` (`MODEL_MASK.spare = boneId`), Rule 5 provenance publisher, and CLI.
2. **Checked-In Assets (`assets/models/explorer/` + `assets/models/manifest.json`):**
   - Published `explorer-suit.e6a6365e.glb` (`1942 / 888 / 148` tris), `explorer-suit.{normal,mr}.{ktx2,png}` (`476.7 KB` total), `prompt.json`, `SOURCE.md`, and `README.md`; registered `explorer/explorer-suit` via `node tools/models/src/cli.ts check --write`.
3. **3D Articulated Explorer Renderer + 120 m Billboard LOD (`packages/render/src/avatars/`):**
   - `suit-bytes.ts`, `suit-partition.ts`, `explorer-suit.ts`, `explorer-suit.wgsl`, `billboard-pipelines.ts`, and `pass.ts`: lazy-loaded (`0 B` on bare `/` behind `?flags=explorer-avatars`), decodes Meshopt `.glb` zero-copy `MODEL_VERTEX_LAYOUT` + BC5 KTX2 (with pure-TS BC5->RGBA8 fallback for non-BC adapters), partitions `<= 120 m` explorers into 3 QEM LOD buckets (`0..35 / 35..75 / 75..120 m`, cross-fading smoothly `112..120 m` into existing lightweight billboards past `120 m`), animates breathing/stride/jetpack-lean in `poseExplorerVertex` (frozen under `reducedMotion`), tints dynamically per human/agent palette, and supports `PrepassPass` `prepass()` depth/normal/motion writes.

## Verification

- `pnpm --filter @arcward/tool-models exec vitest run src/recipes/explorer-suit.test.ts`: **3/3 passed**.
- `pnpm --filter @arcward/render exec vitest run --project node src/avatars/pass.test.ts src/models/glb-wasm.test.ts`: **10/10** + **5/5** passed.
- Part-1 audit fixes: enabled premultiplied alpha blending (`one`, `one-minus-src-alpha`) on `explorer-suit.ts` color pipelines and hoisted `textureSample(suitNormalTex/suitMrTex, ...)` into uniform control flow before per-instance `alpha <= 0.01` return in `explorer-suit.wgsl`.
- **Apple Metal 3 `1440p` High GPU timestamp benchmark (`src/avatars/pass.browser.test.ts`, `f16=true, sw=false`):**
  - `16` articulated 3D explorers (`<= 120 m`): **`p50=0.0792 ms`, `p95=0.0852 ms`** (`<= 0.25 ms` Metal 3 budget, **3.16x** headroom).
  - `64` mixed avatars (`128` instances, 3D explorers + billboards + agent emblems): **`p50=0.4943 ms`, `p95=0.4957 ms`** (`< 2.5 ms` CI guard).
- **Turnaround contact sheet:** `tools/bench/src/sculpt-shot/` (`#5860` / `PR #5866`) was still queued on `[chromium-slot]` during this PR's slot and not yet on `origin/main`; full 3D pose animation, `> 120 m` billboard LOD switch, `roHost` depth occlusion parity, and Metal 3 pixel tests pass in `packages/render/src/avatars/pass.browser.test.ts`.

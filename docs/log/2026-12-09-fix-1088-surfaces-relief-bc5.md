# 2026-12-09: Terrain surfaces 2K BC5 KTX2 opt-in, material classifier fix, and rock/cliff micro-relief (#1088)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** Closes #1088
- **Branch:** `antigravity/fix-1088-surfaces-relief-bc5`

## Root causes fixed

1. **Hardware 2K BC5 KTX2 opt-in (`packages/render/src/device/device.ts`):**
   - `createGpu()` now adds `'texture-compression-bc'` to `requiredFeatures` whenever `adapter.features.has('texture-compression-bc')`. Previously Chrome on Apple Metal 3 and desktop GPUs always fell back to 1024px uncompressed `rgba8unorm` PNGs (`2k/fallback/*.png`) instead of streaming the committed 2048px hardware BC5 KTX2 arrays (`2k/bc/*.ktx2`, 2× sharper normals, ~40% less VRAM, zero Canvas2D decode/JS mip stall).
2. **Material classifier bug (`packages/render/src/terrain/pass.ts`):**
   - Fixed `classifyTerrainSurfaceId`, which previously swapped `sand` (`1u`) and `grass` (`2u`) and missed `rock` (`3u`) on slopes under `44°` (`1 - localNz > 0.28`). Now accurately classifies `water (0u)`, `snow (4u)`, `foundation (5u)`, `rock (3u)` (`> 33°` slopes or neutral-dark rock texels), `sand (1u)`, and `grass (2u)`.
3. **Tactile 2K micro-relief, crevices, sandy shore preservation & mid/far geology (`packages/render/src/terrain/terrain-material.wgsl`, `packages/render/src/terrain/materials/provinces.ts`):**
   - Replaced linear normal-map averaging (`mix(nRg, mN, ...)`) in `surfaceSamplePlanar` with C¹-continuous additive Whiteout derivative combination (`1.35 * fineFade` + `1.15 * macroFade * macroBlend * mix(0.88, 0.62, fineWeight)`), preserving crisp 2K close-up cracks alongside rotated macro rock facets out to `1600 m` (`detailFade = 45..360 m`, `macroFade = 180..1600 m`).
   - Strengthened zero-mean micro-height cavity (`2.0×` flats, `2.75×` talus/cliff bedrock, clamped `[0.44, 1.38]`) and scanned roughness delta (`2.2×`) to match `manifest.json`'s real `stdHeight` (`0.084–0.112`) and `stdRoughness` (`0.012–0.042`), and matched prepass fine normal strength (`1.35 * fineFade`) so GTAO/contact shadows see identical crevices.
   - Preserved warm sandy beaches (`materialId == 1u` samples resident `sand` layer `4u` and retains warm sand chroma when the active province's flat slot is moss/soil/ice).
   - Updated default `bloom-downs` surface set (`snowLineM: 950 -> 1450` so dry `850–1200 m` rocky mountains stop bleaching white, grounded earthy talus tint, `strataStepM = 48`, `strataStrength = 0.28`), started triplanar earlier (`0.86 -> 0.64`, `30.7°–50.2°`), and added zero-extra-tap periodic analytical macro geological crag & weathering relief across `70 m – 8.5 km`.
4. **Tests:** Added `packages/render/src/device/device.test.ts` and updated `materials.test.ts` + `surfaces-wiring.browser.test.ts`.

## Checks & Live Apple Metal 3 Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint`: PASS (`350` files, `0` issues)
- `@arcward/render` Node Vitest (`src/device/`, `src/terrain/`): **13/13 files, 89/89 tests PASS**
- `@arcward/render` Chromium WebGPU (`materials`, `surfaces-wiring`, `terrain/pass`, `frame/hifi`): **4/4 files, 25/25 tests PASS** (`format: 'bc'` verified live)
- `node tools/bench/visual/cli.ts --hardware` (`1920×1080`, Apple Metal 3): **4/4 PASS**
- Live Chrome Apple Metal 3 (`1440×900 high`, `0` errors):
  - Verified **`26/26` `2k/bc/*.ktx2`** hardware BC5 textures streaming cleanly (`200 OK`, `0` PNG fallbacks) on both `/r/kulnon-berosrus/ba-bil` and `/r/amber-hollow`.
  - Locked **60 fps (`16.7 ms avg / 16.7 ms worst`, `surfaces 0.00 ms`)** with rich 2K moss/soil relief on `amber-hollow` and rugged stratified granite peaks on `kulnon-berosrus/ba-bil`.

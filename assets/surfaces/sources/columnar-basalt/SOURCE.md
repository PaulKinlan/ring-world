# Columnar basalt (`columnar-basalt`)

- **Provider / Model:** Arcward Nano Banana 3 (`nano-banana-3`)
- **Licence:** CC0 1.0 Public Domain (project-authored offline relief plate)
- **Design Spec:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.1)
- **Source Resolution:** `1024x1024` square orthographic plate (packed to `2048x2048` 2K / `1024x1024` 1K BC5 KTX2 + PNG fallback)
- **Source SHA-256:** `9b842315bb54f5c65e348147df714f758b1b37be07ecb17cbf2b7438ff851923`
- **Default Tile Scale:** `3.5 m`
- **Normal Strength:** `4.4` (`repairSeam: true`)

## Verbatim Prompt

> Tightly packed fractured pentagonal and hexagonal basaltic rock columns viewed straight on, sharp stepped cleavage planes at varied fracture heights, crisp vertical cooling joints and crystalline micro-fractures across flat broken column faces, angular volcanic mineral grain and shallow splintered crevices. Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.

## Colour-Free Conversion & Seamlessness Verification

- Stripped immediately to Rec. 709 linear luminance (zero chroma), toroidally illumination-detrended, and verified with `tools/surfaces/from-height.ts`:
  - `rawTilt`: `0.0087` (`<= 0.16`), `postTilt`: `0.0034` (`<= 0.04`)
  - `seamRatioH`: `0.5635` (`<= 1.35`), `seamRatioV`: `0.5282` (`<= 1.35`)
  - `crossEnergyRatio`: `1.3497` (`<= 1.50`), `repaired`: `true`
  - `meanNx`: `0.0002`, `meanNy`: `-0.0001` (`|mean| <= 0.03`), `steepFraction`: `0`
- **WGSL Tinting:** Sampled with Whiteout triplanar mapping on steep cliff walls (Needle Sea spires, Ember Breach fractures) under the shared star light.

## Reproducing

```bash
node tools/surfaces/from-height.ts --in .cache/surfaces-raw/columnar-basalt.png --out .cache/surfaces-out/columnar-basalt --size 2048 --strength 4.4 --repair-seam
node tools/surfaces/pack.ts --cache .cache/surfaces --out assets/surfaces
node tools/surfaces/pack.ts --verify --out assets/surfaces
```

# Builder alloy plate (`builder-alloy-plate`)

- **Provider / Model:** Arcward Nano Banana 3 (`nano-banana-3`)
- **Licence:** CC0 1.0 Public Domain (project-authored offline relief plate)
- **Design Spec:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.1)
- **Source Resolution:** `1024x1024` square orthographic plate (packed to `2048x2048` 2K / `1024x1024` 1K BC5 KTX2 + PNG fallback)
- **Source SHA-256:** `ad18950cd89c25604add3d5dff09a63a615fc1d44497b90876e30b808c5988f5`
- **Default Tile Scale:** `3.0 m`
- **Normal Strength:** `3.2` (`repairSeam: true`)

## Verbatim Prompt

> Interlocking precision-machined megastructure hull armor plates made of ancient structural alloy, large asymmetrical bevelled hexagonal and rectangular panels separated by recessed thermal expansion channels, micro-milled brushed surface grain, flush recessed circular inspection ports and countersunk structural rivets along panel perimeters, subtle micro-pitting from millennia of exposure. Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.

## Colour-Free Conversion & Seamlessness Verification

- Stripped immediately to Rec. 709 linear luminance (zero chroma), toroidally illumination-detrended, and verified with `tools/surfaces/from-height.ts`:
  - `rawTilt`: `0.0179` (`<= 0.16`), `postTilt`: `0.0031` (`<= 0.04`)
  - `seamRatioH`: `0.2824` (`<= 1.35`), `seamRatioV`: `0.2211` (`<= 1.35`)
  - `crossEnergyRatio`: `1.2353` (`<= 1.50`), `repaired`: `true`
  - `meanNx`: `-0.0001`, `meanNy`: `-0.0013` (`|mean| <= 0.03`), `steepFraction`: `0`
- **WGSL Tinting:** Tinted by province rock and Builder structural palettes on foundation exposures (materialId == 5u) and Machine Coast; low meanRoughness catches grazing starlight while recessed seams remain matte.

## Reproducing

```bash
node tools/surfaces/from-height.ts --in .cache/surfaces-raw/builder-alloy-plate.png --out .cache/surfaces-out/builder-alloy-plate --size 2048 --strength 3.2 --repair-seam
node tools/surfaces/pack.ts --cache .cache/surfaces --out assets/surfaces
node tools/surfaces/pack.ts --verify --out assets/surfaces
```

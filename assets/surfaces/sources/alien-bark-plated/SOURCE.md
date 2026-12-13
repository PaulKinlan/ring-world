# Alien bark plated (`alien-bark-plated`)

- **Provider / Model:** Arcward Nano Banana 3 (`nano-banana-3`)
- **Licence:** CC0 1.0 Public Domain (project-authored offline relief plate)
- **Design Spec:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.1)
- **Source Resolution:** `1024x1024` square orthographic plate (packed to `2048x2048` 2K / `1024x1024` 1K BC5 KTX2 + PNG fallback)
- **Source SHA-256:** `1a552bd97f89e27b6364072d51055d1b1866f4b73fa2e127577fb8d05eb8b9d1`
- **Default Tile Scale:** `1.5 m`
- **Normal Strength:** `4.2` (`repairSeam: true`)

## Verbatim Prompt

> Exotic giant-tree alien bark composed of overlapping thick tessellated diamond and shield-shaped dermal plates separated by deep sinuous sap-vein fissures, fine vertical fibrous grain etched across each raised plate, gnarled nodular ridges and organic weathered plate edges. Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.

## Colour-Free Conversion & Seamlessness Verification

- Stripped immediately to Rec. 709 linear luminance (zero chroma), toroidally illumination-detrended, and verified with `tools/surfaces/from-height.ts`:
  - `rawTilt`: `0.011` (`<= 0.16`), `postTilt`: `0.0018` (`<= 0.04`)
  - `seamRatioH`: `0.577` (`<= 1.35`), `seamRatioV`: `0.5906` (`<= 1.35`)
  - `crossEnergyRatio`: `0.9873` (`<= 1.50`), `repaired`: `true`
  - `meanNx`: `0.0004`, `meanNy`: `0.0012` (`|mean| <= 0.03`), `steepFraction`: `0`
- **WGSL Tinting:** Tinted by province soil-rock and species bark palettes on Redwold root slopes and alien forest floors.

## Reproducing

```bash
node tools/surfaces/from-height.ts --in .cache/surfaces-raw/alien-bark-plated.png --out .cache/surfaces-out/alien-bark-plated --size 2048 --strength 4.2 --repair-seam
node tools/surfaces/pack.ts --cache .cache/surfaces --out assets/surfaces
node tools/surfaces/pack.ts --verify --out assets/surfaces
```

# Chitin strata (`chitin-strata`)

- **Provider / Model:** Arcward Nano Banana 3 (`nano-banana-3`)
- **Licence:** CC0 1.0 Public Domain (project-authored offline relief plate)
- **Design Spec:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.1)
- **Source Resolution:** `1024x1024` square orthographic plate (packed to `2048x2048` 2K / `1024x1024` 1K BC5 KTX2 + PNG fallback)
- **Source SHA-256:** `d8e2a467917c89087d6e65bd202667c86c29fcd92d0b8030ac262ea2ccb88aa4`
- **Default Tile Scale:** `3.0 m`
- **Normal Strength:** `4` (`repairSeam: true`)

## Verbatim Prompt

> Overlapping curved calcified biological-mineral strata plates resembling ancient fossilized carapace shelves and wind-eroded layered reef shale, smooth slightly domed ridge crests stepping down into sharp undercut laminae crevices, subtle longitudinal rib striations across each curved plate. Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.

## Colour-Free Conversion & Seamlessness Verification

- Stripped immediately to Rec. 709 linear luminance (zero chroma), toroidally illumination-detrended, and verified with `tools/surfaces/from-height.ts`:
  - `rawTilt`: `0.0069` (`<= 0.16`), `postTilt`: `0.0053` (`<= 0.04`)
  - `seamRatioH`: `0.6547` (`<= 1.35`), `seamRatioV`: `0.6072` (`<= 1.35`)
  - `crossEnergyRatio`: `1.1532` (`<= 1.50`), `repaired`: `true`
  - `meanNx`: `0.0001`, `meanNy`: `0.0035` (`|mean| <= 0.03`), `steepFraction`: `0`
- **WGSL Tinting:** Pairs with surfaceStrataTint on Banded Reach slope aprons and Amber Erg crusts; waxy mid-low roughness contrasts cleanly with matte sand.

## Reproducing

```bash
node tools/surfaces/from-height.ts --in .cache/surfaces-raw/chitin-strata.png --out .cache/surfaces-out/chitin-strata --size 2048 --strength 4 --repair-seam
node tools/surfaces/pack.ts --cache .cache/surfaces --out assets/surfaces
node tools/surfaces/pack.ts --verify --out assets/surfaces
```

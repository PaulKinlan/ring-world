# Monolith relief (`monolith-relief`)

- **Provider / Model:** Arcward Nano Banana 3 (`nano-banana-3`)
- **Licence:** CC0 1.0 Public Domain (project-authored offline relief plate)
- **Design Spec:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.1)
- **Source Resolution:** `1024x1024` square orthographic plate (packed to `2048x2048` 2K / `1024x1024` 1K BC5 KTX2 + PNG fallback)
- **Source SHA-256:** `e106d0fbb9941f7e9050cd09d9820751504a3ee07b3d5f7cd8748610169b2a8b`
- **Default Tile Scale:** `2.5 m`
- **Normal Strength:** `3.6` (`repairSeam: true`)

## Verbatim Prompt

> Weathered ancient monolithic architectural masonry carved with fine geometric non-linguistic relief friezes, recessed concentric astronomical arc grooves, precision stepped bevel channels, mathematical tick-marks, and subtly eroded stone-ceramic slab joints with hairline age fissures. Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.

## Colour-Free Conversion & Seamlessness Verification

- Stripped immediately to Rec. 709 linear luminance (zero chroma), toroidally illumination-detrended, and verified with `tools/surfaces/from-height.ts`:
  - `rawTilt`: `0.0011` (`<= 0.16`), `postTilt`: `0.0021` (`<= 0.04`)
  - `seamRatioH`: `0.5164` (`<= 1.35`), `seamRatioV`: `0.3617` (`<= 1.35`)
  - `crossEnergyRatio`: `0.8707` (`<= 1.50`), `repaired`: `true`
  - `meanNx`: `0`, `meanNy`: `-0.0016` (`|mean| <= 0.03`), `steepFraction`: `0`
- **WGSL Tinting:** Tinted by province stone/sand/alloy palettes on Stillwater Pans ancient bedrock, Banded Reach terraces, and Machine Coast plinths.

## Reproducing

```bash
node tools/surfaces/from-height.ts --in .cache/surfaces-raw/monolith-relief.png --out .cache/surfaces-out/monolith-relief --size 2048 --strength 3.6 --repair-seam
node tools/surfaces/pack.ts --cache .cache/surfaces --out assets/surfaces
node tools/surfaces/pack.ts --verify --out assets/surfaces
```

# Xenomoss lattice (`xenomoss-lattice`)

- **Provider / Model:** Arcward Nano Banana 3 (`nano-banana-3`)
- **Licence:** CC0 1.0 Public Domain (project-authored offline relief plate)
- **Design Spec:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.1)
- **Source Resolution:** `1024x1024` square orthographic plate (packed to `2048x2048` 2K / `1024x1024` 1K BC5 KTX2 + PNG fallback)
- **Source SHA-256:** `413b857fd26a6ad134248621f5f2e1aae7b6cd8c1e059cf6c2cff56cebe799b1`
- **Default Tile Scale:** `1.8 m`
- **Normal Strength:** `2.2` (`repairSeam: true`)

## Verbatim Prompt

> Dense alien botanical ground-cover carpet formed of interlocking fibrous cellular moss cushions and delicate branching mycelial latticework, organic hexagonal-voronoi sponge pores surrounded by velvety raised spore-tuft ridges, multi-scale tangled tendrils filling shallow hollows, completely non-terrestrial botanical micro-topography. Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.

## Colour-Free Conversion & Seamlessness Verification

- Stripped immediately to Rec. 709 linear luminance (zero chroma), toroidally illumination-detrended, and verified with `tools/surfaces/from-height.ts`:
  - `rawTilt`: `0.0025` (`<= 0.16`), `postTilt`: `0.0011` (`<= 0.04`)
  - `seamRatioH`: `0.6595` (`<= 1.35`), `seamRatioV`: `0.635` (`<= 1.35`)
  - `crossEnergyRatio`: `0.891` (`<= 1.50`), `repaired`: `true`
  - `meanNx`: `0`, `meanNy`: `0.0005` (`|mean| <= 0.03`), `steepFraction`: `0`
- **WGSL Tinting:** Tinted into Redwold crimson-rose, Bloom Downs emerald-violet, or Glow Fen deep dusk violet from province grass palettes; zero baked RGB colour.

## Reproducing

```bash
node tools/surfaces/from-height.ts --in .cache/surfaces-raw/xenomoss-lattice.png --out .cache/surfaces-out/xenomoss-lattice --size 2048 --strength 2.2 --repair-seam
node tools/surfaces/pack.ts --cache .cache/surfaces --out assets/surfaces
node tools/surfaces/pack.ts --verify --out assets/surfaces
```

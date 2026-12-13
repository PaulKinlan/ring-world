# Alien Flora Frond Alpha-Relief Library (`assets/flora/fronds`)

Colour-free alien flora frond alpha-relief cards for Arcward's close-range LOD0 canopy shading
(Design 71 §3.3 `docs/design/71-offline-nano-banana-pbr-asset-forge.md`, Design 72 §4.3
`docs/design/72-spore-procedural-uniqueness-and-world-experiences.md`, decision
`docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`, tracked in
`#5677`).

Every frond card is stored **without colour** (OpenGL `+Y` tangent-space vein normals, mip-stable
signed-distance-field alpha cutout, and backlit subsurface transmission thickness). Pigment colour
always comes from the ring's star-spectrum `FloraGrammar` palette and seasonal tinting at render
time so every ring produces unique alien foliage hues from the same compact shared GPU atlas.

## Frond card catalogue (all CC0 1.0)

| Card ID | Target Species | Source Generator | Coverage | Mean Trans. | Normal / AT PSNR | BC5 KTX2 (512²) | PNG Fallback (256²) | Total Bytes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `crimson-dome-frond` | `crimson-dome`, `sunburst-crown` | `nano-banana-3` (`prompt.json`) | `0.5415` | `0.5059` | `32.76` / `37.07` dB | `142,099` B | `135,514` B | `277,613` B |
| `orchid-spire-petal` | `orchid-spire`, `meadow-bloom` | `nano-banana-3` (`prompt.json`) | `0.2597` | `0.6527` | `35.05` / `38.18` dB | `97,284` B | `86,076` B | `183,360` B |
| `turquoise-frond-fan` | `turquoise-frond`, `scarlet-fern` | `nano-banana-3` (`prompt.json`) | `0.3078` | `0.5233` | `31.08` / `35.46` dB | `166,879` B | `124,745` B | `291,624` B |
| `mirror-willow-ribbon` | `mirror-willow`, `salt-sedge` | `nano-banana-3` (`prompt.json`) | `0.1908` | `0.5464` | `33.63` / `37.05` dB | `105,415` B | `83,269` B | `188,684` B |
| **Combined total** | **4 cards (16 files)** | **Rule 5 `prompt.json` + `SOURCE.md`** | — | — | — | **`511,677` B** | **`429,604` B** | **`941,281` B** (`<= 1.20 MB`) |

## Channel packing & format

Produced by [`tools/surfaces/flora-fronds.ts`](../../tools/surfaces/flora-fronds.ts) from the
catalogue in [`tools/surfaces/flora-fronds-catalog.ts`](../../tools/surfaces/flora-fronds-catalog.ts)
and indexed by [`manifest.json`](./manifest.json).

- **BC5 KTX 2.0 (`texture-compression-bc` GPUs):**
  - `<id>/<id>.normal.ktx2` (`512×512`, 10 mips, `VK_FORMAT_BC5_UNORM_BLOCK`, ZLIB): `R = normal.x`,
    `G = normal.y` (OpenGL `+Y` branching vein normals; reconstruct `nz` in shader).
  - `<id>/<id>.at.ktx2` (`512×512`, 10 mips, `VK_FORMAT_BC5_UNORM_BLOCK`, ZLIB): `R = SDF alpha`
    (`0.5` iso-contour at the silhouette edge for mip-stable cutouts), `G = backlit subsurface
    transmission thickness`.
- **RGB8 PNG fallback (non-BC GPUs):**
  - `<id>/<id>.normal.png` (`256×256` RGB8): `(nx, ny, nz)` with reconstructed `+Z`.
  - `<id>/<id>.at.png` (`256×256` RGB8): `(sdfAlpha, transmission, 0)`.

## Reproducing and verifying

Requires Node `>= 22.18` (zero extra npm dependencies) and `ffmpeg` on `PATH`:

```bash
# Re-pack one or more orthographic grey-on-black frond plates into assets/flora/fronds:
node tools/surfaces/flora-fronds.ts --out assets/flora/fronds \
  --card crimson-dome-frond=<plate.png> \
  --card orchid-spire-petal=<plate.png> \
  --card turquoise-frond-fan=<plate.png> \
  --card mirror-willow-ribbon=<plate.png>

# Run unit + committed frond library verification tests:
node --test tools/surfaces/flora-fronds.test.ts
```

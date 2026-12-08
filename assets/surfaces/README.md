# Surface Library (`assets/surfaces`)

Colour-free detail textures for Arcward's hybrid surface system (decision
`docs/decisions/2026-12-08-hybrid-surface-textures.md`, design `docs/design/33-visual-target.md`,
`docs/design/34-rendering-pipeline.md`, `docs/design/15-province-themes.md`).

Every surface is stored **without colour** (greyscale height, 2-channel OpenGL `+Y` tangent-space
normal, and linear roughness). Colour always comes from province generation so worlds stay alien
and varied.

## Curated sources (all CC0 1.0 Public Domain)

| Surface ID | Category | Source Asset | Provider & Authors | Licence | Original Res | Mean H / R | Why chosen |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `rock-layered` | Rock (layered) | [Cliff Side (`cliff_side`)](https://polyhaven.com/a/cliff_side) | Poly Haven (James Ray Cock, Jenelle van Heerden, Dario Barresi) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 16384×16384 | `0.583` / `0.860` | Strong horizontal sedimentary strata and eroded cliff ledges that read crisply under triplanar cliff mapping (Banded reach, Needle sea, Amber erg). |
| `rock-broken` | Rock (broken) | [Rock Boulder Cracked (`rock_boulder_cracked`)](https://polyhaven.com/a/rock_boulder_cracked) | Poly Haven (Dario Barresi, Dimitrios Savva) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.410` / `0.802` | Deep angular fracture planes and fractured facets suited to cracked basalt, volcanic breaches, and craggy ridges (Ember breach, Needle sea). |
| `rock-smooth` | Rock (smooth) | [Rock 01 (`rock_01`)](https://polyhaven.com/a/rock_01) | Poly Haven (Rob Tuytel) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.516` / `0.515` | Weathered, water-smoothed mineral faces with moderate specular response for worn bedrock, coasts, and builder masonry (Machine coast, caves). |
| `scree` | Scree | [Rock Ground (`rock_ground`)](https://polyhaven.com/a/rock_ground) | Poly Haven (Rob Tuytel) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.358` / `0.828` | Loose angular talus fragments with strong height relief for height-blending scree slopes into bedrock and soil. |
| `sand` | Sand | [Coast Sand 01 (`coast_sand_01`)](https://polyhaven.com/a/coast_sand_01) | Poly Haven (Rob Tuytel) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.520` / `0.963` | Fine wind-sorted sand grains with subtle ripple relief that blends cleanly around poking rocks and dune crests (Amber erg, beaches). |
| `dry-soil` | Dry soil | [Dirt (`dirt`)](https://polyhaven.com/a/dirt) | Poly Haven (Charlotte Baglioni) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.410` / `0.943` | Matte compacted earth with natural crumb structure and fine grit for forest floors, downs, and dry basins (Bloom downs, Redwold). |
| `wet-mud` | Wet mud | [Ground 094 B (`Ground094B`)](https://ambientcg.com/view?id=Ground094B) | ambientCG (Lennart Demes) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.356` / `0.432` | Genuinely damp silt with low roughness (`0.432`) so wet margins and Glow Fen marshes catch sky reflections. |
| `moss` | Moss | [Moss 002 (`Moss002`)](https://ambientcg.com/view?id=Moss002) | ambientCG (Lennart Demes) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.705` / `0.609` | Dense velvety cushion-moss micro-relief that tints cleanly into green, crimson, or bioluminescent violet growth (Bloom downs, Redwold, Glow fen). |
| `bark-furrowed` | Bark (furrowed) | [Bark Brown 01 (`bark_brown_01`)](https://polyhaven.com/a/bark_brown_01) | Poly Haven (Rob Tuytel) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.414` / `0.903` | Deep vertical ridges and fibrous grooves for large mature trunks and dome-crowned forest giants (Redwold). |
| `bark-smooth` | Bark (smooth) | [Bark Platanus (`bark_platanus`)](https://polyhaven.com/a/bark_platanus) | Poly Haven (Dimitrios Savva) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.649` / `0.875` | Smooth exfoliating plates with subtle ridges contrasting against furrowed bark for varied tree species. |
| `ice` | Ice | [Ice 003 (`Ice003`)](https://ambientcg.com/view?id=Ice003) | ambientCG (Lennart Demes) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 4096×4096 | `0.911` / `0.140` | Glossy fractured ice (`meanR = 0.140`) with crisp stress veins and frost pockets for Blue Shelf and rim glaciers. |
| `salt-crust` | Salt crust | [Mud Cracked Dry Riverbed 002 (`mud_cracked_dry_riverbed_002`)](https://polyhaven.com/a/mud_cracked_dry_riverbed_002) | Poly Haven (Dario Barresi, Dimitrios Savva) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.484` / `0.786` | Polygonal desiccated crust plates with raised curled ridges that capture salt-pan geometry once colour-stripped (Stillwater pans). |
| `pebbles` | Pebbles | [Clean Pebbles (`clean_pebbles`)](https://polyhaven.com/a/clean_pebbles) | Poly Haven (Dario Barresi, Charlotte Baglioni) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 8192×8192 | `0.558` / `0.770` | Rounded water-tumbled cobbles with deep interstitial gaps for crisp height-based blending with sand and mud (Needle sea, Machine coast). |

## Packed layout & channel packing

All outputs are produced by [`tools/surfaces/pack.ts`](../../tools/surfaces/pack.ts) from the
pinned source catalog in [`tools/surfaces/catalog.ts`](../../tools/surfaces/catalog.ts) and
indexed by [`manifest.json`](./manifest.json).

- **BC-compressed KTX 2.0 (desktop/laptop GPUs with `texture-compression-bc`):**
  - `1k/bc/<id>.normal.ktx2` (`1024×1024`, 11 mips) and `2k/bc/<id>.normal.ktx2` (`2048×2048`, 12 mips):
    `VK_FORMAT_BC5_UNORM_BLOCK` (WebGPU `bc5-rg-unorm`), `R = normal.x`, `G = normal.y` (OpenGL `+Y`
    tangent space; reconstruct `nz = sqrt(max(0.0, 1.0 - nx*nx - ny*ny))`), with 3D-renormalized
    mipmaps and KTX 2.0 ZLIB supercompression (`supercompressionScheme = 3`, natively decodable via
    browser `DecompressionStream('deflate')` with zero WASM decoder).
  - `1k/bc/<id>.hr.ktx2` (`512×512`, 10 mips) and `2k/bc/<id>.hr.ktx2` (`1024×1024`, 11 mips):
    `VK_FORMAT_BC5_UNORM_BLOCK` (`bc5-rg-unorm`), `R = linear height`, `G = linear roughness`.
- **Uncompressed RGB8 PNG fallback (GPUs without `texture-compression-bc`):**
  - `1k/fallback/<id>.normal.png` (`512×512`) and `2k/fallback/<id>.normal.png` (`1024×1024`):
    RGB8 `(nx, ny, nz)` (no alpha channel, avoiding `premultiplyAlpha` issues; same `.rg` bindings).
  - `1k/fallback/<id>.hr.png` (`256×256`) and `2k/fallback/<id>.hr.png` (`512×512`):
    RGB8 `(height, roughness, 0)`.
- **Manifest (`manifest.json`):** records per-surface colour-free statistics (`meanHeight`,
  `stdHeight`, `meanRoughness`, `stdRoughness`) for far-distance anti-tiling fade, default tile
  scale (`defaultTileSizeM`), quality metrics (PSNR), exact byte lengths, and SHA-256 checksums.

## Measured download sizes vs budgets

| Tier & Format | Total Size | Budget | Headroom |
| --- | --- | --- | --- |
| **1K BC5 KTX2** (13 surfaces, full mip chains) | **9.63 MB** (`9,627,718` B) | `< 12.00 MB` | 19.8% under budget |
| **2K BC5 KTX2** (13 surfaces, full mip chains) | **37.77 MB** (`37,772,733` B) | `< 40.00 MB` | 5.6% under budget |
| **1K Fallback PNG** (non-BC GPUs) | **8.04 MB** (`8,038,867` B) | `< 12.00 MB` | 33.0% under budget |
| **2K Fallback PNG** (non-BC GPUs) | **32.06 MB** (`32,059,142` B) | `< 40.00 MB` | 19.9% under budget |

## Reproducing and verifying

Requires Node `>= 22.18` (zero extra npm dependencies), `ffmpeg`, and `unzip` on `PATH`:

```bash
# Download pinned CC0 sources (verified by MD5/SHA-256), pack all 13 surfaces, and verify outputs:
node tools/surfaces/pack.ts --download --cache .cache/surfaces --out assets/surfaces

# Verify all committed KTX2/PNG files, SHA-256 hashes, headers, and size budgets without downloading:
node tools/surfaces/pack.ts --verify --out assets/surfaces

# Run unit + committed-library verification tests:
node --test tools/surfaces/pack.test.ts
```

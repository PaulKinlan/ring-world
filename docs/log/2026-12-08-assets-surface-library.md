# 2026-12-08 assets-surface-library (task `assets-surface-library`, issue #150)

Tool: Antigravity (Gemini 4 Neon XHigh). Branch: `antigravity/assets-surface-library-1`. Pull request #214.

## What I did

- **Curated 13 scanned CC0 1.0 Public Domain surfaces** in `tools/surfaces/catalog.ts` and `assets/surfaces/README.md` covering every material archetype in `docs/tasks/assets-surface-library.md` and every province theme in `docs/design/15-province-themes.md`:
  - `rock-layered` (`cliff_side`, Poly Haven, 16K), `rock-broken` (`rock_boulder_cracked`, Poly Haven, 8K), `rock-smooth` (`rock_01`, Poly Haven, 8K), `scree` (`rock_ground`, Poly Haven, 8K), `sand` (`coast_sand_01`, Poly Haven, 8K), `dry-soil` (`dirt`, Poly Haven, 8K), `wet-mud` (`Ground094B`, ambientCG, 8K), `moss` (`Moss002`, ambientCG, 8K), `bark-furrowed` (`bark_brown_01`, Poly Haven, 8K), `bark-smooth` (`bark_platanus`, Poly Haven, 8K), `ice` (`Ice003`, ambientCG, 4K), `salt-crust` (`mud_cracked_dry_riverbed_002`, Poly Haven, 8K), and `pebbles` (`clean_pebbles`, Poly Haven, 8K).
  - Colour maps are excluded; every Poly Haven PNG is pinned by MD5 and every ambientCG ZIP is pinned by SHA-256.
  - Note on `wet-mud`: tested Poly Haven `brown_mud_02` (`meanRoughness = 0.952`, dry) vs ambientCG `Ground094B` (`meanRoughness = 0.432`, genuinely wet) and selected `Ground094B` (`NormalGL`) so wet mud clearly contrasts against `dry-soil` (`0.943`) and `sand` (`0.963`).
- **Built zero-dependency pure-TypeScript packer** in `tools/surfaces/` (no `package.json` added so `pnpm-lock.yaml` stays untouched per `AGENTS.md` rule 10):
  - `tools/surfaces/bc5.ts`: deterministic BC4/BC5 UNORM encoder & decoder with tiered RDO conditioning (flat collapse, 2×2 binary, 2×2 quad, 4×4 per-pixel binary, and full 8-level 4×4 fallback) plus 3D-renormalized tangent-space normal mipmap chain generation and scalar box-filtered mipmaps.
  - `tools/surfaces/ktx2.ts`: Khronos KTX 2.0 writer & validator (`VK_FORMAT_BC5_UNORM_BLOCK = 141`, DFD v1.3 constants verified against Khronos `khr_df.h` / `createdfd.c`, `KTX_SS_ZLIB = 3` supercompression decodable natively in WebGPU browsers via `DecompressionStream('deflate')`, lexicographically sorted KVD, smallest-to-largest mip layout).
  - `tools/surfaces/png.ts`: deterministic adaptive-filtered RGB8 PNG writer & CRC-verified validator (`normal.png` RGB=`(nx,ny,nz)`, `hr.png` RGB=`(height,roughness,0)`, no alpha channel -> zero `premultiplyAlpha` issues and identical `.rg` shader bindings).
  - `tools/surfaces/pack.ts`: CLI & library (`--download`, `--cache`, `--out`, `--verify`) emitting `1k/bc/*.ktx2`, `2k/bc/*.ktx2`, `1k/fallback/*.png`, `2k/fallback/*.png`, and `assets/surfaces/manifest.json` with colour-free far-blend statistics (`meanHeight`, `stdHeight`, `meanRoughness`, `stdRoughness`).
  - `tools/surfaces/pack.test.ts` & `tools/surfaces/tsconfig.json`: unit + integration tests covering BC4/BC5 round-trip, 3D normal mip renormalization, KTX2 DFD/ZLIB round-trip, PNG CRC validation, byte-for-byte determinism, and full verification of all committed files under `assets/surfaces/`.

## Measurements & budgets

Exact byte totals verified by `node tools/surfaces/pack.ts --verify` and `node --test tools/surfaces/pack.test.ts`:

| Tier & Format | Measured Total | Budget | Result |
| --- | --- | --- | --- |
| **1K BC5 KTX2** (13 surfaces, 1024 normal / 512 HR + full mips) | `9.63 MB` (`9,627,718` bytes) | `< 12.00 MB` | **PASS** (19.8% headroom) |
| **2K BC5 KTX2** (13 surfaces, 2048 normal / 1024 HR + full mips) | `37.77 MB` (`37,772,733` bytes) | `< 40.00 MB` | **PASS** (5.6% headroom) |
| **1K Fallback PNG** (512 normal / 256 HR RGB8) | `8.04 MB` (`8,038,867` bytes) | `< 12.00 MB` | **PASS** (33.0% headroom) |
| **2K Fallback PNG** (1024 normal / 512 HR RGB8) | `32.06 MB` (`32,059,142` bytes) | `< 40.00 MB` | **PASS** (19.9% headroom) |

Per-surface colour-free statistics & 2K BC5 PSNR:

| Surface | 1K BC | 2K BC | Mean H | Mean R | 2K Normal PSNR | 2K HR PSNR |
| --- | --- | --- | --- | --- | --- | --- |
| `rock-layered` | 594 KB | 2,025 KB | 0.583 | 0.860 | 31.1 dB | 42.2 dB |
| `rock-broken` | 630 KB | 2,250 KB | 0.410 | 0.802 | 29.5 dB | 43.3 dB |
| `rock-smooth` | 396 KB | 1,705 KB | 0.516 | 0.515 | 31.6 dB | 35.8 dB |
| `scree` | 1,187 KB | 4,397 KB | 0.358 | 0.828 | 27.4 dB | 34.2 dB |
| `sand` | 644 KB | 2,629 KB | 0.520 | 0.963 | 28.1 dB | 42.1 dB |
| `dry-soil` | 717 KB | 3,019 KB | 0.410 | 0.943 | 27.7 dB | 42.4 dB |
| `wet-mud` | 394 KB | 1,380 KB | 0.356 | 0.432 | 36.9 dB | 35.5 dB |
| `moss` | 952 KB | 5,088 KB | 0.705 | 0.609 | 28.3 dB | 33.2 dB |
| `bark-furrowed` | 788 KB | 2,895 KB | 0.414 | 0.903 | 28.4 dB | 39.9 dB |
| `bark-smooth` | 834 KB | 3,249 KB | 0.649 | 0.875 | 27.7 dB | 43.8 dB |
| `ice` | 170 KB | 739 KB | 0.911 | 0.140 | 36.5 dB | 38.9 dB |
| `salt-crust` | 965 KB | 3,912 KB | 0.484 | 0.786 | 26.8 dB | 39.8 dB |
| `pebbles` | 1,130 KB | 3,600 KB | 0.558 | 0.770 | 29.0 dB | 34.1 dB |

## Verification

- Visually inspected packed normal maps (`rock-layered`, `salt-crust`, `pebbles`, `ice`, `bark-furrowed`) confirming crisp tangent-space normal detail and seamless tiling.
- Verified exact byte-for-byte reproducibility by re-packing and comparing `manifest.json` SHA-256 hashes (0 diffs).
- `node --test tools/surfaces/pack.test.ts`: all 8 unit & committed-library tests PASS (including KTX2 ZLIB alignment-1 mip contiguity and tampered-cache MD5/SHA-256 rejection).
- `pnpm exec tsc --noEmit -p tools/surfaces/tsconfig.json`, `pnpm exec biome check tools/surfaces`, and `TURBO_SCM_BASE=origin/main pnpm check`: PASS.
- Follow-up filed: `#237` (`found, dependencies, size-S`) to register `tools/surfaces/package.json` + `pnpm-lock.yaml` workspace link + Turbo inputs covering `assets/surfaces/**` in a dedicated `dependencies` PR per `AGENTS.md` step 5.

## Needs a real GPU

Per `docs/tasks/assets-surface-library.md`: nothing beyond a visual check in `render-surface-materials` (Wave 7).

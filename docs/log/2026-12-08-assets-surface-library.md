# 2026-12-08 assets-surface-library (task `assets-surface-library`, issue #150)

Tool: Antigravity (Gemini 4 Neon XHigh). Branch: `antigravity/assets-surface-library-1`.

## Plan

Implementing task `assets-surface-library` (`docs/tasks/assets-surface-library.md`, decision `2026-12-08-hybrid-surface-textures`):

1. Curate 13 scanned CC0 surfaces from Poly Haven / ambientCG (rock layered, rock broken, rock smooth, scree, sand, dry soil, wet mud, moss, bark furrowed, bark smooth, ice, salt crust, pebbles), verifying CC0 licence, resolution, and seamless tiling for each, and record everything in `assets/surfaces/README.md`.
2. Build `tools/surfaces/pack.ts` (zero new npm dependencies, using Node built-in `zlib` + `ffmpeg` decoding/resizing + deterministic BC5/BC4 block encoder + Khronos KTX2 writer with uncompressed fallback + unit tests) to pack each surface into colour-free height, 2-channel tangent-space normal, and roughness at 1K and 2K, plus `assets/surfaces/manifest.json` containing mean height/roughness and per-surface metadata.
3. Run the packer, verify total 1K download < 12 MB and total 2K download < 40 MB, verify full reproducibility, and commit the packed outputs beside `assets/surfaces/README.md` and `tools/surfaces/pack.ts` (`AGENTS.md` rule 5).

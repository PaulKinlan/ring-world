# Capture and embed live WebGPU hero screenshot in `README.md`

- **Tool / Model:** `antigravity gemini-4-neon` (`visual-qa`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/docs-readme-hero-screenshot`

## What I did

1. Booted live Chrome Apple Metal 3 WebGPU on `origin/main@2ecf8cf4` (post-P0 `#3626` `OverviewSkirtPass` fix, `#3638` Terrain Polish, `#3506` Sky Polish, `#3480` Water Glint, `#3510` Silver-Lining Clouds, `#3421` Sunlit Forest Canopy) and captured 5 Clean-View (`1600×900`) candidate scenes.
2. Inspected all 5 candidates by eye and selected `/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38` (`Fly` + `+200 m`, `h = 208 m`) for its unmistakable Ringworld arch rising overhead, sunlit volumetric clouds, rippled cobalt lake, and vibrant non-shrinking hillside forest with zero artifacts.
3. Captured the final pure borderless canvas shot (`1600×900` JPEG quality 86, `449 KB`, `0` errors) to `docs/images/arcward-hero.jpg`, documented capture provenance in `docs/images/README.md`, and embedded it near the top of `README.md` with accessible alt text and a clickable link to the live view.

## Verification

- Visual inspection of `docs/images/arcward-hero.jpg` (`read_file`): crisp framing, zero HUD chrome, zero floating trees or seams, `449 KB`.
- `node tools/check/src/cli.ts`: **17/17 PASS**.

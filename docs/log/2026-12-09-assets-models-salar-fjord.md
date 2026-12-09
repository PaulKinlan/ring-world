# 2026-12-09 — Publish `salar-prism-pavilion`, `tepui-sky-bridge`, `fjord-cable-station`, `volcanic-forge-vent` Runtime GLBs (`45 -> 49` models)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-salar-fjord`
- **Scope:** Strictly `assets/models/{manifest.json,ruin/salar-prism-pavilion/**,station/tepui-sky-bridge/**,station/fjord-cable-station/**,station/volcanic-forge-vent/**}` + this log file (zero edits to generators, `packages/**`, or `pnpm-lock.yaml`).

## Published runtime GLBs (`45 -> 49` committed models)

1. **`ruin/salar-prism-pavilion`** (`tools/models/generate/salar-prism-pavilion.ts`, `buildSalarPrismPavilionModel`)
   - File: `assets/models/ruin/salar-prism-pavilion/salar-prism-pavilion.ec1d36cc.glb`
   - Metrics: `404,888 B` (`<= 1 MiB`), `14,688` verts, 3 progressive LODs (`[4896, 3000, 600]`), `SOURCE.md` generated.
2. **`station/tepui-sky-bridge`** (`tools/models/generate/tepui-sky-bridge.ts`, `buildTepuiSkyBridgeModel`)
   - File: `assets/models/station/tepui-sky-bridge/tepui-sky-bridge.9b7b5982.glb`
   - Metrics: `490,080 B` (`<= 1 MiB`), `17,412` verts, 3 progressive LODs (`[5804, 5000, 1000]`), `SOURCE.md` generated.
3. **`station/fjord-cable-station`** (`tools/models/generate/fjord-cable-station.ts`, `buildFjordCableStationModel`)
   - File: `assets/models/station/fjord-cable-station/fjord-cable-station.cde2913f.glb`
   - Metrics: `521,312 B` (`<= 1 MiB`), `18,612` verts, 3 progressive LODs (`[6204, 5000, 1000]`), `SOURCE.md` generated.
4. **`station/volcanic-forge-vent`** (`tools/models/generate/volcanic-forge-vent.ts`, `buildVolcanicForgeVentModel`)
   - File: `assets/models/station/volcanic-forge-vent/volcanic-forge-vent.6a87be30.glb`
   - Metrics: `515,680 B` (`<= 1 MiB`), `18,396` verts, 3 progressive LODs (`[6132, 5000, 1000]`), `SOURCE.md` generated.

## Verification

- `pnpm models check`: **PASS (`49 models`)**
- `node tools/check/src/cli.ts`: **PASS (`16/16`)**
- `@arcward/render` Node Vitest (`src/models/glb-wasm.test.ts`, `src/models/pass.test.ts`): **PASS (`2/2` files, `11/11` tests, `968 ms`; WAT/WASM GLB decoder matches TS fallback across all 49 committed `.glb` assets)**

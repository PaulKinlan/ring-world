# fix(worldgen,render/trees): eliminate floating trunk bases on slopes/ridges and blend root collars (#5432)

- **Issue:** Closes #5432
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/fix-5432-tree-ground-blending`
- **Status:** In progress (Draft PR opened; root-cause fixes & verification underway)

## Root Causes & Planned Fixes

1. **Subterranean root-collar skirt + buttress flutes (`packages/worldgen/src/life/shapes/`):**
   - `buildCurvedBranch` starts `flareBase: true` trunks at `y = 0` with no geometry below `y = 0`. Prepend subterranean root-collar skirt ring(s) down to `y = -max(1.2, r0 * 2.8)` (`sway = 0`) plus subtle radial root buttress flutes while preserving above-ground `heightM` / `radiusM`, `MAX_LOD0_TRIS` / `MAX_LOD1_TRIS`, and TS/WASM 0-ULP parity.
2. **Slope-aware downward base embed (`packages/worldgen/src/life/placement/`):**
   - Compensate instance height `h` for local terrain slope / convex ridge curvature across trunk radius (in TS fallback, `life/placement/wasm` Pass 2, `pass2-batch` WASM, and custom generator placement) so coarse clipmap LODs cannot expose trunk rims over sky.
3. **Impostor clip + root-collar ground blending (`packages/render/src/trees/`):**
   - Discard `in.modelPos.y < -0.05` in `impostor-bake.wgsl` so distant Band-2 billboards never bake the buried root skirt.
   - Upgrade `lighting.ts` / `trees.wgsl` root-collar shading with soil-contact AO (`y <= 0.25 m`) and subtle earthy/mossy root-collar ground blending over `y <= 1.4 m` (and upward-facing flares), zero extra draw calls or passes.

## Check Ledger

- Baseline `@arcward/worldgen` Node shapes + placement tests: 10 files / 56 tests PASS (`26.95 s`).
- Full `TURBO_FORCE=true pnpm check --strict` and Metal 3 steep-ridge BEFORE/AFTER visual inspection pending final edits.

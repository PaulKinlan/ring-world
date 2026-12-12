# fix(worldgen,render/trees): eliminate floating trunk bases on slopes/ridges and blend root collars (#5432)

- **Issue:** Closes #5432
- **PR:** https://github.com/PaulKinlan/ring-world/pull/5461 (Draft)
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/fix-5432-tree-ground-blending` (synced with `origin/main` `f9b2d910d`)

## Changes Implemented

1. **Subterranean root-collar skirt + organic buttress flutes (`packages/worldgen/src/life/shapes/`):**
   - `geom.ts`: Extended `TubeRing` with optional `fluteLobes`, `fluteAmp`, `flutePhase`; added azimuthal root-buttress lobe modulation & slope-normal tilting in `MeshBuilder.emitTube` (retaining `tryEmitTubeWasm` for all non-fluted branches/limbs); updated `MeshBuilder.bounds()` and `finalize()` so `heightM` and `radiusM` stay strictly measured over above-ground (`y >= 0`) vertices.
   - `grow.ts`: For `flareBase: true` trunks, prepended a horizontal subterranean root-collar skirt ring at `y = -max(1.35, r0 * 2.85)` (`radius = r0 * 1.48`, `sway = 0`, `fluteAmp = 0.26`) plus a `0.20`-amp fluted `y = 0` ground collar (`lockGround: true`, `sway = 0`), with deterministic `flutePhase` consuming zero RNG draws so branching silhouettes remain intact. Preserved `sampleAlongBranch` parameterization (`baseIdx` skip) and retained the skirt ring in `thinRingsForLod1` (`+8` tris on LOD 1).
   - `grow.test.ts` & `packages/worldgen/golden/1-dev/tree-shapes.json`: Updated `minY <= -1.2` assertion, added buttress-flute & `bounds()`/`finalize()` unit checks, and refreshed golden fingerprints (reason: subterranean fluted root-collar skirt on tree trunks).

2. **Slope- and convex-ridge-aware downward base embed (`packages/worldgen/src/life/placement/`, `packages/worldgen/src/life/wasm/`):**
   - `density.ts` (`applySlopeRidgeEmbed`), `life/wasm/life-pass2-kernel.wat` (`4087 B <= 4096 B`), and `placement/wasm/pass2-batch/pass2-filter-emit.wat` (`4013 B <= 4096 B`): Added deterministic `0`-ULP bit-identical downward embed compensating for steep hillside drop (`slope > 0.15`) and convex ridge curvature (`ridgeDrop = 0.5 * (lapS + lapU) > 0.05`, up to `0.75 m`, water-safe `<= (h - waterLevelM) * 0.5`) across TS fallback, both WASM kernels, and all 13+ pluggable generators while leaving flat terrain untouched.
   - `place.test.ts`, `generator-grounding.test.ts`, `profiles.test.ts`, and `golden-data.json`: Updated height grounding assertions for slope/ridge embed and added explicit flat-vs-steep embed verification.

3. **Impostor subterranean clip + soil-contact AO & root-collar blend (`packages/render/src/trees/`):**
   - `impostor-bake.wgsl`: Added `if (in.modelPos.y < -0.05) { discard; }` so distant Band-2 impostor billboards never bake the buried subterranean root skirt, and matched `shadeBakeAlbedo` to `shadeTreeVertexAlbedo`.
   - `lighting.ts`: Upgraded bark root-collar shading in `shadeTreeVertexAlbedo` with smooth soil-contact AO (`y <= 0.26 m`, `0.48 -> 1.0`), earthy ground-transition tint (`y <= 0.52 m`), and subtle mossy/biome-leaf collar blend over `y <= 1.4 m` weighted toward upward-facing buttress flares (`upN >= 0`).
   - `impostors.test.ts` & `pass.browser.test.ts`: Updated unit shade assertions and added a Metal 3 `TerrainPass` + `TreePass` steep-ridge grounding + `impostor-bake` `-0.05 m` clip browser test.

## Check Ledger

- `pass2-batch/build.ts --check` & `life/wasm/build.ts --check`: PASS (`pass2-filter-emit.wasm = 4013 B`, `life-pass2-kernel.wasm = 4087 B`, both `<= 4096 B`).
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/life/shapes/ src/life/placement/ src/life/wasm/`: **PASS** (100% 0-ULP WASM/TS parity; worst LOD0 `4616 <= 6000` tris, worst LOD1 `753 <= 800` tris; `pass2-batch-wasm = 0.941 ms/tile`).
- `./node_modules/.bin/vitest run --root packages/render --project node src/trees/`: **7/7 files, 61/61 tests PASS**.
- `TURBO_FORCE=true pnpm check --strict --browser=none` (on `253846533`): **19/19 repo checks PASS**, **16/17 uncached Turbo tasks PASS** (`@arcward/worldgen:test:node` `153 passed | 1 skipped`, `@arcward/render:test:node` `326/326` `2377/2377`, `@arcward/sim:test:node` `102 passed | 1 skipped`, `@arcward/collector:test:node` `55/55` `406/406`, `@arcward/web:test:node` `367/368` `2257/2260`). Sole failure: unrelated `apps/web/dev/serve.test.ts` (`3/6` missing COOP/COEP headers on `origin/main` since `b84779537` / `PR #5430`, filed `main-red` issue `#5471`).
- **Pending after reboot / `main-red` `#5471` fix:** Run Metal 3 WebGPU browser tests (`pass.browser.test.ts` + full `TURBO_FORCE=true pnpm check --strict`) under `[chromium-slot]` and visually inspect BEFORE/AFTER steep-ridge PNG screenshots via `read_file`.

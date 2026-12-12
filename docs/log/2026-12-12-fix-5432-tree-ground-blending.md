# fix(worldgen,render/trees): eliminate floating trunk bases on slopes/ridges and blend root collars (#5432)

- **Issue:** Closes #5432
- **PR:** https://github.com/PaulKinlan/ring-world/pull/5461
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/fix-5432-tree-ground-blending`

## Changes Implemented

1. **Subterranean root-collar skirt + organic buttress flutes (`packages/worldgen/src/life/shapes/`):**
   - `geom.ts`: Extended `TubeRing` with optional `fluteLobes`, `fluteAmp`, `flutePhase`; added azimuthal root-buttress lobe modulation & slope-normal tilting in `MeshBuilder.emitTube` (retaining `tryEmitTubeWasm` for all non-fluted branches/limbs); updated `MeshBuilder.bounds()` and `finalize()` so `heightM` and `radiusM` stay strictly measured over above-ground (`y >= 0`) vertices.
   - `root-skirt.ts` & `grow.ts`: For `flareBase: true` trunks, prepended a horizontal subterranean root-collar skirt ring at `y = -max(1.35, r0 * 2.85)` (`radius = r0 * 1.48`, `sway = 0`, `fluteAmp = 0.26`) plus a `0.20`-amp fluted `y = 0` ground collar (`lockGround: true`, `sway = 0`), with deterministic `rootFlutePhase` consuming zero RNG draws so branching silhouettes remain intact. Preserved `sampleRingsAboveGround` above-ground parameterization and retained the skirt ring in `thinRingsForLod1WithSkirt` (`+8` tris on LOD 1). Extracted `root-skirt.ts` (`78` LOC) so `grow.ts` remains `887` LOC (`<= 898` frozen `max-loc` cap).
   - `grow.test.ts` & `packages/worldgen/golden/1-dev/tree-shapes.json`: Updated `minY <= -1.2` assertion, added buttress-flute & `bounds()`/`finalize()` unit checks, and refreshed golden fingerprints (reason: subterranean fluted root-collar skirt on tree trunks).

2. **Slope- and convex-ridge-aware downward base embed (`packages/worldgen/src/life/placement/`, `packages/worldgen/src/life/wasm/`):**
   - `slope-embed.ts` & `density.ts` (`applySlopeRidgeEmbed`), `life/wasm/life-pass2-kernel.wat` (`4087 B <= 4096 B`), and `placement/wasm/pass2-batch/pass2-filter-emit.wat` (`4013 B <= 4096 B`): Added deterministic `0`-ULP bit-identical downward embed compensating for steep hillside drop (`slope > 0.15`) and convex ridge curvature (`ridgeDrop = 0.5 * (lapS + lapU) > 0.05`, capped at `0.75 m`, water-safe `<= (h - waterLevelM) * 0.5`) across TS fallback, both WASM kernels, and all 13+ pluggable generators while leaving flat terrain untouched. Extracted `slope-embed.ts` (`19` LOC) so `density.ts` stays below its `2682` `max-loc` cap.
   - `place.test.ts`, `generator-grounding.test.ts`, `profiles.test.ts`, and `golden-data.json`: Updated height grounding assertions for slope/ridge embed and added explicit flat-vs-steep embed verification.

3. **Impostor subterranean clip + soil-contact AO & root-collar blend (`packages/render/src/trees/`):**
   - `impostor-bake.wgsl`: Added `if (in.modelPos.y < -0.05) { discard; }` so distant Band-2 impostor billboards never bake the buried subterranean root skirt, and matched `shadeBakeAlbedo` to `shadeTreeVertexAlbedo`.
   - `lighting.ts`: Upgraded bark root-collar shading in `shadeTreeVertexAlbedo` with smooth soil-contact AO (`y <= 0.26 m`, `0.48 -> 1.0`), earthy ground-transition tint (`y <= 0.52 m`), and subtle mossy/biome-leaf collar blend over `y <= 1.4 m` weighted toward upward-facing buttress flares (`upN >= 0`).
   - `impostors.test.ts` & `pass.browser.test.ts`: Updated shade parity unit assertions and added a Metal 3 `TerrainPass` + `TreePass` steep-ridge grounding & `impostor-bake` `-0.05 m` clip browser test.

## Check Ledger & Visual Inspection

- `pass2-batch/build.ts --check` & `life/wasm/build.ts --check`: PASS (`pass2-filter-emit.wasm = 4013 B`, `life-pass2-kernel.wasm = 4087 B`, both `<= 4096 B`).
- `node --experimental-strip-types tools/check/src/cli.ts --browser=none`: **20/20 PASS** (incl. `ratchets`, `max-loc`, `dead-code`).
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/life/wasm/wasm.test.ts src/life/placement/wasm/pass2-batch/wasm.test.ts src/life/shapes/grow.test.ts`: **3/3 files, 21/21 PASS** (`0`-ULP WASM/TS parity; worst LOD0 `4616 <= 6000` tris, worst LOD1 `753 <= 800` tris; `pass2-batch-wasm = 0.904 ms/tile`, `0.362 ms` normalized).
- `./node_modules/.bin/vitest run --root packages/render --project node src/trees/`: **7/7 files, 61/61 PASS**.
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/trees/pass.browser.test.ts` (Metal 3): **13/13 PASS in `578 ms`** (warm encode CPU max `0.135 ms <= 3 ms`; steep-ridge grounding + `-0.05 m` impostor clip `179 ms`).
- **Metal 3 BEFORE/AFTER Steep-Ridge Visual Inspection:** Verified via side-by-side `320x180` capture (`ridge-compare-5432.png`) — BEFORE (`y = 0` flat collar on `24 m` steep ridge crest) leaves a visible sky gap under both flared shoulders; AFTER (subterranean fluted skirt + `0.65 m` ridge embed + soil-contact AO/earthy collar) seats flush down both flanks with zero sky gap and smooth root-collar darkening.
- Full uncached `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` synced on latest `origin/main` recorded on PR `#5461`.

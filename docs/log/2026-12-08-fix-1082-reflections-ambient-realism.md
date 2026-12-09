# Log: Sharpen water SSR step resolution and deepen GTAO crevice contrast (`#1082`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)
- **Date:** 2026-12-08
- **Issue:** `#1082`
- **Branch:** `antigravity/fix-1082-reflections-ambient-realism`

## What I did

Fixed two Priority #0 visual realism limitations strictly inside `packages/render/src/reflections/**` and `packages/render/src/ambient/**` (100% disjoint from all open PRs):

1. **Sharpened temporal water & wet-opaque SSR (`packages/render/src/reflections/ssr.wgsl`):**
   - Previously, whenever temporal resolve was active (`sp.flags.z > 0.01`, the production default), `evalWaterSsrPixel` capped `waterMaxSteps` to `6` (`5` for `roughness > 0.15`) and `waterBinSteps` to `2`, jumping `~115 px` per step across a `1920×1080` frame and stepping past coastal cliffs, islands, and shoreline tree silhouettes.
   - Raised `waterMaxSteps` under temporal resolve to `16` (`10` for `roughness > 0.15`) and `waterBinSteps` to `3`, leveraging the existing `16×16` active-water tile classifier, quarter-resolution trace, and reversed-Z `hizMip1` sky early-out.
   - Raised wet-opaque SSR (`csWetOpaqueSsr`) from `5/4` steps (`1` binary step) to `10/6` steps (`2` binary steps) so rain-slick shoreline rocks and cliffs resolve nearby reflections cleanly.

2. **Deepened GTAO crevice & terrain gully occlusion (`packages/render/src/ambient/gtao.ts`):**
   - Updated `DEFAULT_GTAO_CONFIG`: `radiusM: 2.6 -> 3.6`, `falloffStartRatio: 0.25 -> 0.20`, `maxScreenRadiusPx: 32 -> 40`, and `power: 1.0 -> 1.35`.
   - Deepens crevices, boulders, cliff recesses, and trunk bases while keeping open flat ground identically `1.0` (`1.0^1.35 === 1.0`) and foreground trunk silhouettes completely halo-free (`openAo = 1.000`, `behindEdgeAo = 1.000` in real WebGPU browser test) at zero extra GPU cost.

3. **Unit tests (`packages/render/src/reflections/ssr.test.ts`, `packages/render/src/ambient/gtao.test.ts`):**
   - Added `#1082` regression assertions for `waterMaxSteps` / `waterBinSteps` / `wetSteps` in `SSR_WGSL` and `DEFAULT_GTAO_CONFIG` radius (`3.2 <= radiusM < 4.0`), `power > 1.0`, and flat-plane unity (`1.0 ** power === 1.0`).

## Verified Measurements & Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`349` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections/ src/ambient/`: PASS (`6/6` files, `35/35` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/reflections/pass.browser.test.ts src/ambient/pass.browser.test.ts src/ambient/wiring.browser.test.ts`: PASS (`3/3` files, `14/14` tests; `footAo = 0.745`, `openAo = 1.000`, `behindEdgeAo = 1.000`, `flat-plane warm encode CPU = 0.011 ms`)
- Live Chrome Apple Metal 3 captures (`1280×720 high`, `0` errors) across `kulnon-berosrus` steep fjord (`h=380 m`), `ref-from-the-ridge` (`h=1000 m`), and archipelago (`h=1200 m`): crisp mountain/ridge reflections across rippling bays with zero errors.
- `pnpm bench --visual --hardware`: **4/4 PASS** on Apple Metal 3 (`ref-first-light` 0.08%, `ref-from-the-ridge` 0.01%, `ref-into-the-star` 0.13%, `ref-long-dusk` 0.02%).

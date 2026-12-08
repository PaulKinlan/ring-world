# WaterfallsPass order and water-pass rapids hook

- Status: proposed
- Date: 2026-12-08
- Decided by: Antigravity Fable 5.2 High (`@render-taa`)

## Context

`docs/tasks/render-waterfalls.md` produces three elements that interact directly with adjacent passes:
1. Kilometres-tall rim cascades drawn against the rim wall (`u = +-widthM / 2`) up to 200+ km away where no `TerrainPass` tiles exist (`depth == 0` in the opaque depth buffer), so `AtmospherePass` (order `300`, which rejects `depth == 0` pixels) never shades pixels over open rim walls or distant arch surfaces.
2. Flowing waterfall ribbons and mist (`laptop` soft depth-faded billboards; `hero` ray-marched mist volumes) sitting in front of nearby terrain tiles (`depth > 0`) and plunging into riverbed pools.
3. Rapids foam and brightness boosts on steep reaches flagged in `worldgen-water-network` (`FEATURE_KIND.rapids`), supplied to `render-water` (`PASS_ORDER.water = 280`).

## Decision

1. **`WaterfallsPass` runs at local order `WATERFALLS_PASS_ORDER = 305`** (after `PASS_ORDER.atmosphere = 300`, before `PASS_ORDER.clouds = 310`), using a single shared `GPURenderPassEncoder` (`loadOp: 'load'`, `depthReadOnly: true`) across its three premultiplied-HDR pipelines (`ribbon`, `volume`, `billboard`) and evaluating exact `SKY_ATMOS_WGSL` aerial perspective analytically in its vertex stages.
2. **Staged worldgen & `render-water` contracts**:
   - `packages/render/src/waterfalls/features.ts` mirrors `FEATURE_KIND` (`waterfall=1, rapids=2, rimCascade=3, dryCascade=4`) and `NetworkFeatureInput` locally so `@arcward/render` respects Layer 6 boundaries (`never imports @arcward/worldgen`).
   - `WaterfallsPass.connectWaterPass` and `createRapidsBoostAt(features, circumferenceM)` stage against `WaterPass`'s agreed optional rapids contract (`setRapidsTuning(Partial<RapidsTuning>)` + `rapidsBoostAt` tile-packing weight into `waterMetaTex.a`, aligned directly with `@render-post` `#748`).

## Consequences

- Near waterfalls against terrain and 200 km rim cascades against the rim wall both receive physically matched aerial perspective without double-hazing terrain falls or needing per-pass changes to `AtmospherePass` or `packages/core`.
- Once `#152` and `#323` (`PR #404`) merge and `apps/web` wires province network outputs (`worldgen-link.ts`), `PASS_ORDER.waterfalls` (or keeping `305`) can be formalized cleanly alongside `SKY_PASS_ORDER = 260`.

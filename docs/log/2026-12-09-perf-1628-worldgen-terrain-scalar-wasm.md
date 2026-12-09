# 2026-12-09 — `perf(worldgen/terrain,wasm)` scalar heightfield kernel (`#1628`)

**Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `render-taa`)
**Issue:** `#1628`

## Profiling findings (`origin/main@c0fc8d20`)

While auditing `#3929` item 4 targets (`worldgen-model-sites`, `worldgen/lore`, `packages/noise`, `packages/worldgen/src/terrain`):
- `worldgen/lore`: already sub-ms (`generateRingHistory = 57.11 us/call`, `generateSiteInscription = 3.26 us/call`, Node Vitest).
- `packages/noise`: already ships `packages/noise/src/wasm/` (`fbm2Wasm`, `ridged2Wasm`, tile & batch kernels).
- `models/sites.ts` (`modelSitesFor`, L2 = `0.0538 ms/tile`, L7 = `0.6719 ms/tile` on `great` `wrecked`): `standingHeight` evaluates `groundAndWaterAt` up to 5x per candidate.
- `terrain/wasm/terrain-kernel.wasm` (`3,908 B`) only accelerates 67x67 tile generation (`fillTileBaseHeights`, `classifyTileMaterials`), leaving scalar `evalBaseHeightNormalised` pure TS (`3.789 us/call`), making:
  - `heightAt`: `4.205 us/call` (~90% in `evalBaseHeightNormalised`; real `BUDGETS.heightAtUs = 5 us`)
  - `groundAndWaterAt`: `4.314 us/call` (~88% in `evalBaseHeightNormalised`)
  - `groundFor(ctx).sweepCapsule`: `251.85–273.43 ms` per 200 sweeps (`1.26–1.37 ms/sweep`)
  - `raycastGround`: `649.672 ms` per 200 grazing rays (`3.25 ms/ray`)

## Plan

1. Add synchronous `<= 4,096 B` WAT/WASM companion module `packages/worldgen/src/terrain/wasm/scalar-kernel.wat` (+ `.wasm`, `bytes.ts`, `scalar-runtime.ts`) implementing 0-ULP bit-exact `evalBaseHeight(ts0, s, u, octaveEnd)`:
   - Direct WASM-to-WASM imports of `@arcward/detmath` `dsin` and `dcos` (no JS math trampoline).
   - Builder layout (`fbm2` 3 octaves + `dcos` band modulation + `smoothstep` rim spill).
   - 9-cell Voronoi province blend with `(ix, iy)` cache so sequential nearby terrain/ground/raycast/site queries reuse the 9 cell hashes.
   - Fused local `fbm2` + `ridged2` octaves (`0..octaveEnd`) with `octave0`-split `dsin` terracing only when any active province has `terraceStepM > 0`.
2. Wire `evalBaseHeightScalarWasm` into `evalBaseHeightNormalised` (`packages/worldgen/src/terrain/layers.ts`), keeping pure-TS `evalBaseHeightNormalisedTs` exported for `generateTileTs` (`terrain/tile.ts`) benchmark parity and `workerd` TS fallback.
3. Verify `0-ULP` bit-exact parity (`wasm-scalar.test.ts`), Rule-9 `10x` `@arcward/perfkit` `measureBudget` speedups (`heightAt`, `groundAndWaterAt`, `modelSitesFor`, `sweepCapsule`, `raycastGround`), and full `tools/check` / CI suite.

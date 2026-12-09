# 2026-12-09 — `#1101` PR 1/2: Craft Velocity-Predictive LOD Look-Ahead & Prefetch Modules

- **Tool / model:** `[antigravity gemini-4-neon-high]` (`@render-post`)
- **Issue:** `#1101` (`Refs #1101`, `Refs #331`) — PR 1/2 (purely additive core look-ahead & prefetch modules; PR 2/2 wires them into `packages/render/src/terrain/stream.ts` and `apps/web/src/integration/worldgen-link.ts` behind `?flags=craft` once `#1071` v2 merges).
- **Branch:** `antigravity/feat-1101-craft-lod-lookahead`

## What changed

Four brand-new, zero-collision modules (zero edits to `packages/render/src/craft/craft.wgsl`, `particles.ts`, `pass.ts`, `terrain/stream.ts`, or `packages/core/**`):

1. `packages/render/src/craft/lookahead.ts`
   - `CRAFT_LOOKAHEAD_MIN_SPEED_MPS = 25`, `CRAFT_LOOKAHEAD_MAX_DIST_M = 24_000`, `CRAFT_LOOKAHEAD_MAX_TILES = 12`
   - `createCraftLookaheadVector()`, `resetCraftLookaheadVector(out)`
   - `selectCraftPrefetchLod(speedMps, altitudeM)` — maps speed/altitude bands to appropriate terrain LOD level
   - `computeCraftLookaheadInto(telemetry, out)` — zero-allocation look-ahead distance, forward corridor width, heading unit vector, and prefetch LOD computation (strictly inactive when speed < 25 m/s or telemetry absent)
   - `velocityBiasedTilePriority(basePriority, tileCenterS, tileCenterU, cameraS, cameraU, lookahead, circumferenceM)` — identity when look-ahead is inactive or for fallback root tiles (`basePriority < -5_000`); otherwise applies a bounded forward boost along the craft's velocity corridor with ring-wrap aware `s` delta
   - `planCraftPrefetchTilesInto(cameraS, cameraU, lookahead, circumferenceM, outSlots)` — zero-allocation, deduplicated forward corridor tile planner wrapping cleanly across `s = 0` via `floorMod`, capped at `CRAFT_LOOKAHEAD_MAX_TILES` (`12`)
2. `packages/render/src/craft/lookahead.test.ts`
   - 5 Node unit tests covering idle/low-speed inactivity, high-speed heading & LOD selection, `s = 0` ring-wrap corridor planning & deduplication, fallback-root preservation in `velocityBiasedTilePriority`, and normalised CPU budget verification via `@arcward/perfkit` `measureBudget`.
3. `apps/web/src/craft/lookahead.ts`
   - `computePredictiveFocusS(currentS, telemetry, circumferenceM, enabled)` — returns exact `currentS` when disabled (`?flags=craft` off) or below speed threshold, and wraps predictive focus cleanly across `[0, circumferenceM)`.
   - `CraftPrefetchController` — bounded prefetch scheduler (`maxPerTick = 4`, `maxInFlight = 8`), skips already-resident or in-flight tiles, and cancels stale queued/in-flight prefetch jobs on heading reversal, ring switch, or disable.
4. `apps/web/src/craft/lookahead.test.ts`
   - 3 Node unit tests verifying `computePredictiveFocusS` wrapping & flag gating, plus `CraftPrefetchController` per-tick/in-flight caps, deduplication, and stale-job cancellation.

## Verification & measurements

All checks run locally on the final commit (off-GPU, Node Vitest):
- `pnpm exec biome check packages/render/src/craft/lookahead.ts packages/render/src/craft/lookahead.test.ts apps/web/src/craft/lookahead.ts apps/web/src/craft/lookahead.test.ts` — PASS (`0` errors/warnings)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/craft/lookahead.test.ts` — PASS (`5/5`)
  - `@arcward/perfkit` `measureBudget` (look-ahead + 12-tile corridor plan + priority bias per frame): **`5.24 µs/frame`** normalised (`runnerFactor = 1.00`, budget `50 µs/frame` — **~9.5x headroom**)
- `pnpm --filter @arcward/web exec vitest run --project node src/craft/lookahead.test.ts` — PASS (`3/3`)
- `pnpm --filter @arcward/render typecheck && pnpm --filter @arcward/web typecheck` — PASS
- `pnpm --filter @arcward/web build` — PASS

## Follow-up (PR 2/2 — `Closes #1101`)

Once this PR and `#1071` v2 merge onto `main`:
- Wire `computeCraftLookaheadInto` + `velocityBiasedTilePriority` + `planCraftPrefetchTilesInto` into `packages/render/src/terrain/stream.ts` (strictly behind `?flags=craft`, identity when inactive/idle).
- Wire `computePredictiveFocusS` + `CraftPrefetchController` into `apps/web/src/integration/worldgen-link.ts`.
- Run full integration + WebGPU / headless verification and close `#1101`.

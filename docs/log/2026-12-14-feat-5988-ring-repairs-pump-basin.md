# Log: `feat-5988-ring-repairs-pump-basin` (#5988)

- **Date:** 2026-12-14
- **Author:** `[antigravity gemini-flash-next]` (`@render-sky`)
- **Issue:** [Ring repairs: make restored machinery change the landscape over time](https://github.com/PaulKinlan/ring-world/issues/5988) (`Closes #5988`)
- **Branch:** `antigravity/feat-5988-ring-repairs-pump-basin`
- **Flag:** `?flags=pump-basin` (`stage: 'experimental'`, `ownerIssue: 5988`, `reviewBy: '2027-03-01'`)

## 1. First Playable Slice Design (`?flags=pump-basin`)

- **Published Benchmark Prototype Seed & Matched Overlook Camera:**
  - Seed spec: `amber-hollow` (`presets.small`, `condition: 'failing'`), bounded deterministic basin & channel footprint (anchored cleanly on dry ground away from O'Neill Option B glass bays and vacuum rings).
  - Ridge overlook camera looks down the dry channel toward the catchment pool and pumping station headworks; before/midway/filled views all frame the same channel and shoreline without HUD dependencies.
- **Bounded Hydraulic Model, Clock & Catch-up Semantics (`#5052` compatible):**
  - Clock source: `ringNowS(world.clock)` from `@arcward/sim/clock` (`free` pause/accelerate semantics when `scale === 0` or `scale > 1`, `real` mode epoch-aligned wall-clock semantics unaffected by `offsetS` previews).
  - Monotonic bounded catch-up: saved `{ completedAtS, lastUpdatedAtS, fillProgress }` integrates elapsed `ringNowS` delta in O(1) time clamped to `[0, MAX_CATCHUP_DELTA_S]` per step, never regressing water across `#5052` free-clock reloads and never double-counting inflow across save/reload or repeated completion events.
- **Single Authoritative Water State:**
  - Both `@arcward/sim` (`activeWater` -> `water/system.ts` -> `water/controller.ts` + `surveyView`) and `@arcward/web` tile patches (`TerrainPass.preloadTile` + `WaterPass.upsertTile` over `__arcwardPumpBasinPort`) read the exact same deterministic basin channel surface height solver (`samplePumpBasinWaterAt`).
- **Staged `packages/core` Contract Plan:**
  - Keeps `packages/core` untouched in this prototype PR (uses `PUMP_BASIN_FAULT_ID` + dedicated `MessagePort` bridges matching `__arcwardDigging*Port`).
  - Follow-up additive `contract` PR (when promoting beyond `experimental`): add `'pump-station'` to `RingFaultKind` / `RING_FAULT_KIND_IDS` (`packages/core/src/ring-faults.ts`) and `DEFAULT_REPAIR_SEQUENCES` (`packages/sim/src/ring-repairs/types.ts`).
- **Rollback & Disable Plan:**
  - Runtime: omit `?flags=pump-basin` (default off on bare `/`) -> 0 scans, 0 allocations, 0 VRAM tile patches, and untouched `Water`/`Ground`.
  - Permanent removal: delete `packages/sim/src/pump-basin/`, `apps/web/src/pump-basin/`, `apps/web/src/flags/pump-basin.ts`, and remove the `save-registry/stores.ts` entry; older saves ignore absent pump data safely.

## 2. Implementation & Budgets

Measured on `amber-hollow` (`presets.small`, `condition: 'failing'`) with `?flags=pump-basin`:

- **Resolved Published Prototype Site (`resolvePumpBasinSite`):** `centerAbsS = 2621984.0 m`, `centerU = 0.0 m`, `workSitePos.ts0 = 40967` (`4` repair steps * `1.5 s` = `6.0 s`, `48` total work units).
- **Spatial & Tile Footprint:** `[centerAbsS - 96 m, centerAbsS + 96 m]` x `[centerU - 64 m, centerU + 64 m]` (`192 m x 128 m`), patching **`6 / 12`** active level-0 tiles (`<= 3,072` cell cap).
- **Compact Save Record:** **`225 B` / `4,096 B` cap** stored under `arcward.pump-basin.v1:<ringKey>`.
- **Tick CPU Budget (`[sim-pump-basin]`):** `dormant = 0.037 us/tick`, `active = 0.119 us/tick` (`factor = 1.00`, zero per-tick allocations).
- **Hydraulics & Catch-up:** `FILL_DURATION_S = 96 s`, bounded O(1) delta integration clamped to `MAX_CATCHUP_DELTA_S = 3600 s`, headworks inflow `0.85 m/s` at full pool (`2.45 m` max depth over bowl bed).
- **Verification Scope:** Off-GPU strict workspace gate (`pnpm check --strict --browser=none`) verified on the latest committed HEAD (recorded in the PR check comment); headless Chromium integration & live GPU preview screenshots await `[chromium-slot]` in Part-2.

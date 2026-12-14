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

*(In progress — bounds and off-GPU strict test results will be recorded here before Part-1 audit.)*

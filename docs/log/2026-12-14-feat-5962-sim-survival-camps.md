# Log: `sim-survival-camps` (#5962)

- **Date:** 2026-12-14
- **Author:** `[antigravity gemini-flash-next]`
- **Task:** [sim-survival-camps](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-render-sky-eb4ac455/docs/tasks/sim-survival-camps.md) (`Closes #5962`)
- **Branch:** `antigravity/feat-5962-sim-survival-camps`

## What Was Built

Implemented M5 Survival Camps strictly inside `packages/sim/src/survival-camps/**` plus the additive barrel re-export in `packages/sim/src/index.ts` (generated via `exports-cli.ts`):

- **`makeCamp(world, pos, opts?)`:**
  - Strictly dormant (`null`, zero mutations) when `?flags=survival` (`SIM_SURVIVAL_FLAG`) is inactive or on O'Neill Option B glass window bays (`isSurvivalPosOnOptionBWindow`).
  - Atomically consumes `'fire-kit'` + `'lean-to'` from inventory or detects a built shelter enclosure hearth (`evaluateShelterEnclosureInto` on `getBuildingInstanceBuffer`, or explicit `SURVIVAL_BUILDING_ENCLOSURE_EVENT`-shaped `recordBuildingEnclosure` / `opts.enclosure` warmth/beacon input).
  - Initializes an `InventoryPack`-shaped camp cache (`DEFAULT_CAMP_STORE_SLOTS = 24`, `DEFAULT_CAMP_STORE_WEIGHT_KG = 120`), auto-sets the first camp as active wake point (and updates `setSurvivalShelterPos`), and emits `obs.event('survival.camp_made', { campId, source, address, minutesSinceStart })` using canonical `@arcward/address` (`formatAddress`) formatting.
- **`setWakePoint` / `wakePointOf` / `setArrivalPoint`:**
  - Moves the single active wake point per ring between established camps while leaving earlier camps intact as stores; falls back to the recorded arrival `RingPos` when no camp is active on the current ring.
- **`campStore` / `storeItemInCamp` / `takeItemFromCamp` / `grantCampItem`:**
  - Exposes real `InventoryPack`-shaped caches enforcing slot, stack, and weight bounds atomically across player pack and camp caches.
  - Accepts loaded `@arcward/content` catalogs (`loadSurvivalItems()`) via structural `CampCatalogLike` (`setSurvivalItemCatalog` / `{ catalog }`), with built-in definitions matching `packages/content/src/survival-items/items/*.json` so `packages/sim/package.json` stays untouched and compliant with workspace import/layer checks (`tools/check/src/imports.ts`).
- **Warmth & Recovery (`evaluateCampBonusInto`, `stepSurvivalCamps`):**
  - Uses packed `Float64Array` coordinates per `World` (`MAX_SURVIVAL_CAMPS = 128`) for zero-allocation O(N) circumferential distance lookup, syncing active survival shelter warmth and health recovery inside camp radius while dormant when survival is off.
- **Dawn Timer (`timeToDawnS(spec, nowS, pos)`):**
  - Reuses `@arcward/light` (`dayFractionAt`, `dayLengthS`) across `squares`, `orbital`, and `artificial` light schemes to compute seconds remaining until local dawn (`0.25` day fraction), safely returning `0` on degenerate/zero-day light specs.
- **Snapshots (`exportCampSnapshot`, `importCampSnapshot`):**
  - Save-safe, prototype-pollution-guarded (`Object.hasOwn`, `__proto__`/`constructor`/`prototype` rejection), ring-key-validated world snapshots with zero browser storage calls inside `@arcward/sim` (compatible with `apps/web/src/save-registry/` persistence rules, `docs/design/48-keep-your-world.md`).

## Verification & Budget Measurements

- **Unit & Budget Suite (`packages/sim/src/survival-camps/survival-camps.test.ts`):** `7/7` passed (`21 ms`).
- **50-Camp Per-Tick Lookup Budget (`measureBudget`):**
  - Raw best round: **`0.262 µs` (`0.000262 ms`)** per lookup across `50` camps on a Great Ring.
  - Normalised: **`0.262 µs`** (`runnerFactor = 1.00`), well under the `< 0.02 ms` (`20 µs`) budget and `< 0.20 ms` Rule-9 ceiling.
- **Typecheck & Lint (`pnpm -r typecheck` + `pnpm biome check`):** `28/28` packages typechecked cleanly; `0` lint errors or warnings (`// biome-ignore-all assist/source/organizeImports` added in `packages/sim/src/index.ts` header block so both `tools/check/src/exports.ts` ASCII order and Biome pass; filed `found` `#6044` for the upstream `gen-exports` vs Biome `-` / `/` sort divergence).
- **Off-GPU Strict Suite (`--browser=none`):** *(pending commit + run on exact PR head)*.

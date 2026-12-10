# 2026-12-10 — M5 Gear-Survival Cross-Bridge Sync & O'Neill Option B Beacon Guard (`?flags=gear`)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-m5-gear-survival-bridge`

## Summary

Strictly inside `apps/web/src/gear/{bridge.ts,gear.test.ts}` (zero edits outside `apps/web/src/gear/**`):

1. **O'Neill Option B Glass Window-Strip Guard (`isGearPosOnOptionBWindow`):**
   - Normalizes both even (`bands: 6`) and odd (`bands: 3`) Option B cylinders to `3L+3W` strips and refuses `deploy-beacon` over transparent glass strips (`{ ok: false, reason: 'invalid-target' }`), keeping deployed Shelter Beacons strictly on solid Land Strips.
2. **Live `?flags=survival` -> `?flags=gear` Material Sync (`INVENTORY_HUD_EVENT`):**
   - Listens to `arcward:inventory` and syncs harvested/salvaged/crafted M5 materials (`builder-alloy`, `resonator-shard`, `conduit-cell`, `rope-coil`, `insulated-wrap`, `shelter-beacon`, `transit-relay-kit`) into the gear `World`'s `InventoryPack` automatically, unifying `?flags=survival` and `?flags=gear` into one cohesive M5 progression loop.
3. **Shelter Beacon Broadcast (`GEAR_BEACON_DEPLOYED_EVENT = 'arcward:gear-beacon-deployed'`):**
   - Emits `arcward:gear-beacon-deployed` whenever a Shelter Respawn Beacon anchors on solid land, with clean listener teardown in `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **0 errors in `apps/web/src/gear/**`**
- `biome check apps/web/src/gear/`: **PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS**
- `@arcward/web` Node Vitest (`src/gear/gear.test.ts`, `src/gear/render-bridge.test.ts`, `src/skeleton/bundle-diet.test.ts`): **PASS**

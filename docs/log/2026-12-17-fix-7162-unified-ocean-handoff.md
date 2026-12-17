# Fix #7162: Unified ocean shading and altitude-adaptive water handoff

## Goal

Eliminate the high-altitude ocean colour cliff, `14.0–16.1 km` Z-fighting strip, and `WATER_MAX_TILE_LEVEL = 6` horizontal tile cutoff reported on `gunor-fulha/ba-bil/-121.137,0.065?t=0.256&look=180.2,-21.3&class=small&terrainVersion=2` at `h = 5.8 km` dawn (`06:07`), following Option A in `docs/decisions/2026-12-17-unified-ocean-shading-and-altitude-handoff.md`.

## Baseline diagnosis

- Captured live WebGPU A/B screenshots at `h = 5.8 km` (`flags=fly`, `flags=fly,no-render-water`, `flags=fly,no-render-clouds`):
  - Default frame reproduced pitch-black `WaterPass` ocean with cyan island halos, mottled Z-fighting strip across `y = 43.5%..49%`, and a sharp horizontal `L6/L7` cutoff against warm golden-tan `TerrainPass` ocean.
  - Disabling `WaterPass` (`no-render-water`) eliminated the cliff, mottled strip, and cutoff completely, confirming all three artifacts originate at the `WaterPass` / `TerrainPass` / `OverviewSkirtPass` handoff.
- Filed unassigned issue #7164 for the separate blocky mid-distance clouds visible in the same screenshot.

## Implementation notes

(In progress.)

## Verification

(Pending.)

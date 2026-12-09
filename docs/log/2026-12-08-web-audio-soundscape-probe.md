# 2026-12-08 — Spatial Worldgen Acoustic Probe & `?flags=audio-soundscape` M2 Upgrade (`#1131`, `#1132` PR 2/2)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-1131-1132-web-audio-probe`
**Issues:** `Closes #1131`, `Closes #1132`

## What was done

1. **Spatial Worldgen Acoustic Probe (`apps/web/src/audio/world-probe.ts` + `world-probe.test.ts`):**
   - Samples `@arcward/worldgen` (`createWater`, `heightAt`, `climateInto`, `plantCover`, `featuresNear`) on a compact 9-point local compass stencil (`center` + 4 near `20 m` + 4 mid `72 m`):
     - **True water & submersion:** Detects oceans, inland lakes, and elevated highland rivers at any elevation (`h < water.surfaceM`), eliminating both inland dry-basin ocean false positives and silent highland rivers. Computes directional listener-frame stereo `waterPan` (`(-sin(yaw), cos(yaw))`) and flow-derived `waterFlow` (calm lake vs coastal surf vs rushing river).
     - **Spatial waterfalls & rim cascades:** Detects steep flowing cascades from water surface drops/flow velocity AND queries `featuresNear(pos, 220)` for notable `'waterfall'` features, driving directional `waterfallProximity` and `waterfallPan`.
     - **Living-world biome ambience:** Computes `foliageRustle` and `biomeChorus` from local `plantCover`, `climateInto` wetness & temperature, and AGL fade (`0` high in the sky, underwater, or in frozen/barren deserts).
     - **Terrain shelter & canyon cliff echo:** Computes valley/lee `shelter` and steep gorge `cliffEcho` from local terrain stencil rise & steep direction count, fading smoothly with altitude.

2. **`?flags=audio-soundscape` Upgrade & High-Altitude Fix (`apps/web/src/flags/audio-soundscape.ts` + `.test.ts` + `.browser.test.ts`):**
   - Fixed `#1131` high-altitude `-26 dB` double-attenuation bug: removed the `airDensity: effScale * effScale` + `setWindOverride` workaround and now streams true listener altitude & speed via `handle.setMotion(live.pos.h, speedMps)` (plus `initialHeightM`/`initialSpeedMps` on startup) with unmodified surface `spec.atmosphere.density`.
   - Raised 10 Hz teleport filter (`TELEPORT_POLL_M = 50_000 m`) so high-speed personal ships compute accurate `speedMps` -> `craftAirspeed` slipstream without dropping to `0`.
   - Wired `probeWorldAcoustics` (with cached `AcousticWorldQueries` reset on `onRingChange` and dispose) into `computeSoundscapeSnapshotParams`, scaling underground cave `dripActivity` by local climate wetness.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web typecheck`: PASS
- `pnpm --filter @arcward/web lint`: PASS (`199 files`, 0 issues)
- `pnpm --filter @arcward/web exec vitest run --project node src/audio/world-probe.test.ts src/flags/audio-soundscape.test.ts`: **2/2 files, 8/8 tests PASS**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/audio-soundscape.browser.test.ts`: **1/1 PASS**
- **World-probe CPU budget (`@arcward/perfkit` `measureBudget` against real `@arcward/worldgen`, budget `< 0.5 ms` per 10 Hz poll):**
  - `0.0888 ms` raw / `0.0888 ms` normalised (`factor=1.00`, `~5.6x` under budget)

# Session log: 2026-12-11-fix-5013-altitude-locality-audio

- **Tool / Model:** Antigravity (Gemini)
- **Issue:** #5013 (`audio: ground and animal sounds still play while flying high in the air (altitude/locality gating)`)
- **Branch:** `antigravity/fix-5013-altitude-locality-audio`

## Root Causes Found

1. **Excessive AGL ceilings in default-on ground/animal engines:**
   - `packages/audio/src/habitat-acoustics/engine.ts` kept bird chirps at 100% up to 250 m AGL and audible to 900 m AGL, insect chorus to 800 m AGL, canopy rustle to 700 m AGL, and coastal surf to 500 m AGL.
   - `packages/audio/src/biome-ambience/types.ts` kept avian/cricket choruses audible up to 260 m AGL and canopy rustle to 220 m AGL.
   - `apps/web/src/audio-director/types.ts` kept `redwood-canopy` (active on default `ring-v1`) audible up to 350 m AGL, `tidal-estuary` to 220 m AGL, `coral-lagoon` to 340 m AGL, and `obsidian-steppe` to 400 m AGL.
   - `apps/web/src/audio/world-probe.ts` kept `biomeChorus` (high-pitched insect/bird grains) active up to 91 m AGL.
2. **Stale `groundH` and missing syncs while flying in `audio-director/boot.ts`:**
   - `refreshGroundH()` exited early whenever `simMode === 'fly'`, leaving `lastGroundH` stale after flying off elevated terrain over valleys/seas and under-reporting `aglM`.
   - `offView` did not re-sync `tidalEstuary`, `redwoodCanopy`, `obsidianSteppe`, or `coralLagoon` when `aglM` changed.
3. **Missing AGL and vertical-distance attenuation in `?flags=fauna`:**
   - `packages/audio/src/fauna/types.ts` attenuated only by atmospheric `airDensityScale` (~12 km scale height) and forced `faunaDensity >= eco * 0.7`, so ground birds, insects, grazers, and burrowers played at high altitude.
   - `apps/web/src/fauna/boot.ts` did not pass `aglM` or filter creature audio by vertical distance (`|creatureH - pos.h|`).

## Changes Made

- Tightened AGL attenuation curves across `habitat-acoustics` (birds 18–85 m, insects 10–55 m, canopy 15–75 m, surf 25–140 m), `biome-ambience` (birds 18–90 m, crickets 10–60 m, canopy 15–85 m), `audio-director` (`redwood-canopy` 20–90 m, `tidal-estuary` 15–80 m, `coral-lagoon` 18–90 m, `obsidian-steppe` 25–120 m), and `world-probe` (`CANOPY_MAX_AGL_M = 54`, 6–60 m).
- Updated `apps/web/src/audio-director/boot.ts` to keep `groundH` fresh during flight and sync all ground-biome engines immediately on altitude transitions in `offView`.
- Added optional `aglM` ground-fauna attenuation to `packages/audio/src/fauna/types.ts` (`faunaParamsFromWorldState`) while keeping nearby aerial gliders audible, and wired `aglM` + vertical proximity filtering in `apps/web/src/fauna/boot.ts`.
- Added unit regression tests across `habitat-acoustics`, `biome-ambience`, `fauna`, and `audio-director`.

# 2026-12-10 — O'Neill Option B Glass-Strip & Cylinder End-Cap Acoustics (`apps/web/src/audio/{world-probe,builders-hall}.ts`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-web-audio-oneill-acoustics`

## What changed
Strictly scoped inside `apps/web/src/audio/{world-probe,builders-hall,world-probe.test,builders-hall.test}.ts` (zero edits to `packages/core`, `apps/web/src/flags/`, `audio-director/`, `audio-compass/`, `sound-mixer/`, or `pnpm-lock.yaml`; zero extra runtime imports, cold-boot-diet safe):

1. **O'Neill Option B Structural Glass-Strip Acoustics (`apps/web/src/audio/world-probe.ts`):**
   - Exported `resolveOneillOptionBWindowPairs(spec)` and `isOneillOptionBWindowStrip(spec, sNorm)` matching `@arcward/worldgen`'s `resolveCylinderBandPairs` / `isWindowStrip` bit-for-bit across even `bands: 6` (`3L+3W`), odd `bands: 3`, default `oneill-banded-v1`, Option A (`oneill-habitat-v1`), and open rings (`ends !== 'caps'`), with zero runtime `@arcward/worldgen` import.
   - Inside `probeWorldAcoustics`: on Option B transparent structural glass strips, strictly suppresses phantom `foliageRustle` (`0`) and `biomeChorus` (`0`) and resolves near-surface footsteps (`agl <= 4 m`, non-wading) to resonant structural `'foundation'` instead of `'grass'`.
2. **O'Neill Cylinder Bulkhead Dome & Glass-Mullion Hall Resonance (`apps/web/src/audio/builders-hall.ts`):**
   - Inside `computeBuildersHallResonance` (strictly `0` in vacuum `airDensity <= 0.005`, strictly `0` above `airThicknessM`, strictly `0` on open rings):
     - Adds smooth hemispherical axial end-cap bulkhead dome metallic reflection (`<= 0.72`) as `|u| -> widthM / 2` (`smoothFalloff(distToCapM, 35, 260)`).
     - Adds smooth structural glass-strip hull reflection (`<= 0.52`, altitude-faded `6 -> 48 m` AGL) when walking over Option B glass mullions.
3. **Tests (`world-probe.test.ts`, `builders-hall.test.ts`):**
   - Pinned bit-for-bit parity with `worldgen.resolveCylinderBandPairs` & `worldgen.isWindowStrip` across `bands: 6`, `bands: 3`, omitted bands, Option A, and open rings.
   - Pinned land-strip vs glass-strip canopy/chorus/footstep behavior and cylinder end-cap dome, glass-strip altitude fade, open-ring isolation, and strict `0` vacuum silence.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `./node_modules/.bin/biome check apps/web/src/audio/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/audio/*.test.ts`): **4/4 files PASS**
  - `world-probe.ts` Rule-9 bench: **`raw = 0.0451 ms, normalised = 0.0451 ms` (`factor = 1.00`, real budget `< 0.50 ms`)**
  - `builders-hall.ts` Rule-9 bench: **`0.0006 ms/call` (`factor = 1.00`, real budget `< 0.10 ms`)**

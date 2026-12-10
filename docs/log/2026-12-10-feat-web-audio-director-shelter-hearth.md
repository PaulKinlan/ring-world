# 2026-12-10 — Wire Live M5 `shelter-hearth` AudioWorklet into `?flags=audio-director`

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-web-audio-director-shelter-hearth`

## What changed
Wires the live **23rd procedural AudioWorklet (`shelter-hearth`, `#3258`)** into `?flags=audio-director` strictly inside `apps/web/src/audio-director/{types,boot,audio-director.test}.ts` (now **11 live procedural AudioWorklets** orchestrated by `AudioDirector`; zero edits to `packages/core`, `apps/web/src/flags/`, `apps/web/src/audio/`, or `pnpm-lock.yaml`; cold-boot-diet safe):

1. **Types & Deterministic Sample Mapping (`apps/web/src/audio-director/types.ts`):**
   - Exported `AUDIO_DIRECTOR_SHELTER_BASE_GAIN = 0.72`, `AudioDirectorShelterStatus`, `BuildShelterHearthInput`, `buildShelterHearthSample`, and `resolveAudioDirectorShelterStatus`.
   - Added `shelter: AudioDirectorShelterStatus` to `AudioDirectorStatus` and `shelter: ShelterHearthHandle | null` to `AudioDirectorController`.
2. **Live M5 Cross-Feature DOM Event Bridge (`apps/web/src/audio-director/boot.ts`):**
   - Lazily starts `startShelterHearth` on user gesture unlock routed to `director.categoryInput('ambience')` (with optional `startShelter` injection hook for deterministic tests and graceful fallback on worklet rejection).
   - Passively listens to **`arcward:building-enclosure`** (`BUILDING_ENCLOSURE_EVENT` from M5 Building Enclosure v2 `#3334`) and **`arcward:gear-beacon-deployed`** (`GEAR_BEACON_DEPLOYED_EVENT` from M5 Gear-Survival Bridge `#3283`) with `doc -> win` event deduplication, blending `enclosure = Math.max(caveEnclosure, shelterEnclosure)` so ambient music and exterior storms naturally soften indoors.
   - Couples exterior wind/rain from `arcward:weather` into muffled roof/wall storm acoustics, preserves pressurized-dome vacuum honesty (`muffledStorm === 0`, interior hearth/beacon audible), suppresses Option B glass window strips cleanly, resets shelter state on ring swap, and cleans up listeners + worklet handle on `stop()`.
3. **Tests (`apps/web/src/audio-director/audio-director.test.ts`):**
   - Pinned `buildShelterHearthSample` pressurized vacuum dome honesty, live `arcward:building-enclosure` hearth/material/enclosure coupling, muffled exterior weather storm, `arcward:gear-beacon-deployed` beacon resonance, O'Neill Option B window suppression, ring swap reset, AudioWorklet failure graceful fallback, and full teardown.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/audio-director/audio-director.test.ts` + `src/skeleton/bundle-diet.test.ts`): **PASS**

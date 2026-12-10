# 2026-12-10 — Audio Compass v5 (`apps/web/src/audio-compass/{radar,boot,audio-compass.test}.ts`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-audio-compass-v5`

## What changed
Upgrades `?flags=audio-compass` strictly inside `apps/web/src/audio-compass/{radar,boot,audio-compass.test}.ts` (zero CSS/layout edits — preserves `#3236`'s verified `1440×900` & `820×820` `0 px` overlap and `@media (forced-colors: active)` specificity; zero edits to `apps/web/src/flags/`, `packages/core`, `audio-director/`, or `pnpm-lock.yaml`; cold-boot-diet safe):

1. **`22 -> 24+` Future-Proof World Generator Soundscape Parity (`radar.ts`):**
   - Added curated acoustic soundscape classes & nature radar cues for `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, and `obsidian-steppes-v1` while retaining future-proof fallback for any `24+` live generator.
2. **Live M3/M4/M5/M6 Cross-Feature Acoustic Radar Blips (`radar.ts`, `boot.ts`):**
   - Passively listens (with `doc -> win` deduplication, ring-swap reset, and full `stop()` teardown) to:
     - **`arcward:building-enclosure`** -> M5 Shelter Hearth / Pressurized Shelter Dome (`habitat` cue, remaining audible inside pressurized domes even in airless vacuum!).
     - **`arcward:gear-beacon-deployed`** -> M5 Shelter Respawn Beacon directional homing cue (`navigation`, radio bearing even in airless vacuum).
     - **`arcward:fauna-call`** -> M3 Wildlife Herd Call (`beckon`/`soothe`/`scatter` + responder count, `nature` cue with 15 s TTL auto-expiry).
     - **`arcward:transit-relay-repaired`** -> M4/M5 Repaired Transit Relay (`tube` / `rim-wall` corridor homing cue, `navigation`).
   - Surfaces **M6 Orbital Relay & Rim Launch / Axial Docking Corridor** (`navigation` cue) automatically at orbital altitudes (`h >= 20,000 m`).
3. **Tests (`audio-compass.test.ts`):**
   - Pinned `>= 22` live `listWorldGenerators()` parity + `24` curated profiles + future synthetic generator fallback, all 4 live event bridges, 15 s fauna-call TTL expiry, M6 orbital corridor cue, vacuum pressurized-dome honesty, ring swap reset, and full listener teardown.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `ui-hygiene`, `pr-quality-guards`)
- `./node_modules/.bin/biome check apps/web/src/audio-compass/`: **0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`audio-compass.test.ts` + `bundle-diet.test.ts`): **PASS**

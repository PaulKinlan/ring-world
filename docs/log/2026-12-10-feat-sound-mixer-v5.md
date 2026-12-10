# 2026-12-10 — Sound Mixer v5 (`apps/web/src/sound-mixer/{model,sound-mixer.test}.ts`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-sound-mixer-v5`

## What changed
Upgrades `?flags=sound-mixer` strictly inside `apps/web/src/sound-mixer/{model,sound-mixer.test}.ts` (zero CSS changes — preserves `#3126`'s verified `1440×900`/`820×820` `0 px` overlap and `@media (forced-colors: active)` specificity; zero edits to `apps/web/src/flags/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe):

1. **9 Curated Acoustic Mix Presets (`7 -> 9`, `model.ts`):**
   - Preserves all 7 existing presets (`balanced`, `nature`, `calm`, `flight`, `volcanic`, `glacial`, `silent`) and adds:
     - **`shelter`** (*Shelter Hearth*): warm M5 timber hearth embers with softly muffled exterior storm and quiet footsteps (`{ master: 0.86, music: 0.58, habitat: 0.96, movement: 0.52, weather: 0.48 }`).
     - **`orbital`** (*Orbital Cabin*): serene M6 celestial Builders' Gate choir and pressurized cabin hush (`{ master: 0.84, music: 0.94, habitat: 0.68, movement: 0.35, weather: 0.25 }`).
2. **Live M5 `Shelter Hearth` Director Telemetry Chip (`model.ts`):**
   - Extended `extractDirectorTelemetry` with `id: 'shelter'` (`Hearth <pct>%`, `Dome <pct>%`, `Enclosed <pct>%`, or `Standby`) pairing 1:1 with `AudioDirector` `shelter` status (`#3356`).
3. **`24+` Generator Soundscape & Live `desert-canyon` Layer Parity (`model.ts`):**
   - Added live `'desert-canyon'` layer (`#3169`/`#3247`) to `canyon-rift-v1`, `salt-flats-v1`, `desert-dunes-v1`, `mesa-buttes-v1`, and `badlands-hoodoos-v1`.
   - Added curated profiles for `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, and `obsidian-steppes-v1` + future-proof fallback for any `24+` generator.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `ui-hygiene`, `pr-quality-guards`)
- `./node_modules/.bin/biome check apps/web/src/sound-mixer/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`sound-mixer.test.ts`, `bundle-diet.test.ts`): **PASS**
- `@arcward/web` real Chromium (`sound-mixer.browser.test.ts` at `1440×900` & `820×820`): **PASS**

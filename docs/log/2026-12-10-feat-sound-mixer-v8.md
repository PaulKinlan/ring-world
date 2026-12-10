# 2026-12-10 — Sound Mixer v8: Live `tidal-estuary` & `redwood-canopy` Telemetry Chips + Forest/Wetland Layer Parity

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sound-mixer-v8`
- **Scope:** Strictly `apps/web/src/sound-mixer/{model.ts,boot.ts,sound-mixer.test.ts,sound-mixer.browser.test.ts}` + this log file.

## What was built

1. **Live M3 `tidal-estuary` & `redwood-canopy` Telemetry Chips (`model.ts`, `boot.ts`):**
   - Added `'tidal-estuary'` (`Tidal Estuary` — `Mangrove`/`Tidal Flats`/`Salt Marsh`/`Cenote Basin` + `%`) and `'redwood-canopy'` (`Redwood Canopy` — `Redwood Grove`/`Cloud Canopy`/`Mist Ravine`/`Timber Ridge` + `%`) to `SoundMixerEngineChipId` and `extractDirectorTelemetry`.
   - Marked both chips as optional DOM-hidden-when-Standby (`el.hidden = isOptionalChip && !chip.active`) with strict vacuum & O'Neill Option B glass-bay suppression.

2. **Curated Generator Soundscape Layer Parity (`model.ts`):**
   - Added `'tidal-estuary'` to `'braided-delta-v1'` and `'limestone-cenotes-v1'` (alongside `'mangrove-deltas-v1'`), and `'redwood-canopy'` to `'redwood-calderas-v1'`, `'cloud-forest-v1'`, and `'terraced-garden-v1'`.
   - Both terrestrial layers stay cleanly muted over O'Neill Option B glass skylight bays.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/web/src/sound-mixer/`: 4 files, 0 issues
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`sound-mixer.test.ts` + `bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium `1440×900` (`sound-mixer.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS

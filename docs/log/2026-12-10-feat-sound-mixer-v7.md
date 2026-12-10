# 2026-12-10 — Sound Mixer v7: Live `cave-drip` & `aurora-choir` Telemetry Chips + Wetland/Aurora Layer Parity

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sound-mixer-v7`
- **Scope:** Strictly `apps/web/src/sound-mixer/{model.ts,boot.ts,sound-mixer.test.ts,sound-mixer.browser.test.ts}` + this log file.

## What was built

1. **Live M3/M6 `cave-drip` & `aurora-choir` Telemetry Chips (`model.ts`, `boot.ts`):**
   - Added `'cave-drip'` (`Cavern Acoustics`) and `'aurora-choir'` (`Aurora Choir`) to `SoundMixerEngineChipId` and `extractDirectorTelemetry`, matching live `AudioDirectorCaveDripStatus` and `AudioDirectorAuroraChoirStatus` 1:1.
   - Marked both chips as optional DOM-hidden-when-Standby (`el.hidden = isOptionalChip && !chip.active`) so the Sound Mixer panel stays compact when outdoors or in serene midday, while lighting up automatically underground (`Karst 84%`, `Undercroft 86%`, `Ice Grotto`, `Ember Tube`, `Root Hall`) or during polar auroras / shadow-square eclipses (`Eclipse Corona · Skylight`, `Fjord Phosphor`, `Relay Harmonic`, `Polar Curtain`).
   - Enforces exact vacuum & Option B honesty (`cave-drip` Standby in vacuum or Option B glass bay; `aurora-choir` Standby in vacuum, transmitting with `· Skylight` under Option B glass skylight bays).

2. **Curated Generator Soundscape Layer Parity (`model.ts`):**
   - Added `'cave-drip'` to `'limestone-cenotes-v1'` & `'karst-towers-v1'`, `'aurora-choir'` to `'bioluminescent-fjords-v1'`, `'glacial-icecap-v1'`, `'glacial-lagoons-v1'`, & `'oneill-banded-v1'`, and `'tidal-estuary'` to `'mangrove-deltas-v1'`.
   - Updated Option B glass skylight filtering in `resolveSoundMixerGeneratorSoundscape` so skyward `'aurora-choir'` remains active over Option B skylight bays alongside `'cylinder-resonance'`, `'weather'`, and `'beacons'`, while terrestrial surface layers stay cleanly muted.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/web/src/sound-mixer/`: 4 files, 0 issues
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`sound-mixer.test.ts` + `bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium `1440×900` (`sound-mixer.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS

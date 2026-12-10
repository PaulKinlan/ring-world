# 2026-12-10 — PR #97: Sound Mixer v10 (`coral-lagoon` Live Telemetry Chip & Reef Soundscape Layer Parity)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Task:** Upgrade `?flags=sound-mixer` (`apps/web/src/sound-mixer/**`) to v10 with live optional `coral-lagoon` telemetry chip parity matching the 33rd procedural AudioWorklet (`packages/audio/src/coral-lagoon/`, `arcward-coral-lagoon`), DOM-hidden when Standby, and reef soundscape layer metadata for `coral-atoll-v1`, `archipelago-v1`, and `bioluminescent-fjords-v1`.

## What Changed

1. **`apps/web/src/sound-mixer/model.ts`**
   - Added `'coral-lagoon'` to `SoundMixerEngineChipId`.
   - Extended `extractDirectorTelemetry` to read `status.coralLagoon` (`active`, `mode` `'atoll-reef' | 'kelp-cove' | 'tide-pool' | 'biolum-shoal'`, `lagoonPresence`, `vacuumSilent`, `optionBSilent`, `inOptionBWindow`) into a `'Coral Lagoon'` chip displaying `'Atoll Reef'` / `'Kelp Cove'` / `'Tide Pool'` / `'Biolum Shoal'` + percentage when active and `'Standby'` in vacuum, on Option B glass skylight bays, or below presence threshold.
   - Added `'coral-lagoon'` to curated generator soundscape layers for `'coral-atoll-v1'`, `'archipelago-v1'`, and `'bioluminescent-fjords-v1'`.
2. **`apps/web/src/sound-mixer/boot.ts`**
   - Marked `'coral-lagoon'` as an optional DOM-hidden-when-Standby telemetry chip (`hidden = true` when inactive).
3. **`apps/web/src/sound-mixer/sound-mixer.test.ts`** & **`sound-mixer.browser.test.ts`**
   - Added 13th Node unit test verifying generator layer parity, all 4 reef modes, and vacuum/Option B Standby honesty.
   - Extended real Chromium browser test to verify `.aw-sm-chip[data-chip="coral-lagoon"]` starts `hidden: true` and reveals `'Atoll Reef 88%'` on live status events.

## Verification

- `./node_modules/.bin/biome check apps/web/src/sound-mixer/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/sound-mixer/sound-mixer.test.ts`, `src/skeleton/bundle-diet.test.ts`): **2/2 files, 16/16 PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/sound-mixer/sound-mixer.browser.test.ts`): **1/1 file, PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS**

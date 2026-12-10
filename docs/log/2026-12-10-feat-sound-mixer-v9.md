# 2026-12-10 — Sound Mixer v9 (`apps/web/src/sound-mixer/**`: Live `obsidian-steppe` Telemetry Chip, Generator Layer Parity & Case-Insensitive Defaulted Option B)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sound-mixer-v9`
- **Scope:** Strictly `apps/web/src/sound-mixer/{model.ts,boot.ts,sound-mixer.test.ts,sound-mixer.browser.test.ts}` + this log file.

## What was built

Upgraded `?flags=sound-mixer` to **Sound Mixer v9** in preparation for the 32nd procedural AudioWorklet (`obsidian-steppe`, 20th live worklet in `?flags=audio-director`):

1. **Live optional `obsidian-steppe` telemetry chip (`model.ts`, `boot.ts`):**
   - Added `'obsidian-steppe'` (`Obsidian Steppe`) chip extracted from `AudioDirectorStatus.obsidianSteppe` (`Basalt Harp`, `Obsidian Plain`, `Sea Stack`, `Mesa Rim` + `%` presence), DOM-hidden while Standby and strictly suppressed in vacuum or O'Neill Option B glass skylight bays.
2. **Curated generator soundscape layer parity (`model.ts`):**
   - Added `'obsidian-steppe'` to curated layer inventories for `obsidian-steppes-v1`, `basalt-columns-v1`, `sea-stacks-v1`, and `mesa-buttes-v1`.
3. **Case-insensitive & non-finite defaulted Option B normalization (`model.ts`):**
   - Hardened `resolveSoundMixerBandPairs` so trimmed case-insensitive `'oneill-banded-v1'` with omitted or non-finite (`NaN`) `bands` resolves to `3` pairs (`3L+3W`), while explicit finite `bands < 2` stays Option A (`0`).

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/biome check apps/web/src/sound-mixer/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`sound-mixer.test.ts` 12/12 + `bundle-diet.test.ts` 3/3): 2/2 files, 15/15 PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/sound-mixer/sound-mixer.browser.test.ts`): 1/1 PASS
- `./node_modules/.bin/vite build apps/web`: PASS

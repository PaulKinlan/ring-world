# 2026-12-10 — Milestone #95: Wire `obsidian-steppe` (`arcward-obsidian-steppe`) as 20th Live Procedural AudioWorklet in `?flags=audio-director`

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Task:** Wire the 32nd procedural AudioWorklet (`packages/audio/src/obsidian-steppe/`, merged in PR `#3947`) into `?flags=audio-director` (`apps/web/src/audio-director/**`) as the **20th live procedural AudioWorklet**, matching the Sound Mixer v9 wire contract (`apps/web/src/sound-mixer/model.ts`, merged in PR `#3959`) 1:1.

## What Changed

1. **`apps/web/src/audio-director/types.ts`**
   - Exported `AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN = 0.64`, `AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS = 18_000`, `AudioDirectorObsidianSteppeStatus`, `BuildObsidianSteppeSampleInput`, `resolveObsidianSteppeMode`, `buildObsidianSteppeSample`, and `resolveAudioDirectorObsidianSteppeStatus`.
   - Extended `AudioDirectorStatus` (`readonly obsidianSteppe: AudioDirectorObsidianSteppeStatus`) and `AudioDirectorController` (`readonly obsidianSteppe: ObsidianSteppeHandle | null`).
   - Curated generator mode resolution (case/whitespace-insensitive):
     - `basalt-columns-v1` → `'basalt-harp'` (`baseAffinity = 0.96`)
     - `obsidian-steppes-v1` → `'obsidian-plain'` (`baseAffinity = 0.94`)
     - `sea-stacks-v1` → `'sea-stack'` (`baseAffinity = 0.84`)
     - `mesa-buttes-v1` / `badlands-hoodoos-v1` → `'mesa-rim'` (`baseAffinity = 0.72`)
   - Enforces exact `0.0000` silence in vacuum (`airDensity <= OBSIDIAN_STEPPE_VACUUM_DENSITY`), on `'wrecked'` hulks, over O'Neill Option B glass skylight bays (including defaulted `oneill-banded-v1` omitted `bands` → `3L+3W` via `isPoseInOptionBSkylightWindow`), and underwater (`heightM < -0.5 || groundH < -1`), with smooth AGL (`140–400 m`) and subterranean cave enclosure damping.
2. **`apps/web/src/audio-director/boot.ts`**
   - Added injectable `startObsidianSteppe` factory option to `AttachAudioDirectorOptions` (defaults to `@arcward/audio`'s `startObsidianSteppe`).
   - Lazily starts `obsidian-steppe` on first user gesture (`unlock()`) routed into `director.categoryInput('ambience')` with graceful rejected-`ready` fallback.
   - Synchronizes live sample parameters across `syncMusicMix`, `onWeather`, `onA11yReducedMotion`, `onReducedMotionMedia`, `onCaveAcoustics`, `onCavesHud`, `onRingChange` (with `reset()` + cooldown reset), and `pollWorldState`.
   - Fires arrival obsidian-shard clinks (`triggerShardClink`, clock-rebase-safe 18 s cooldown) when emerging into active basalt/obsidian steppe (`prev < 0.35 && next >= 0.55`) and fires column resonance (`triggerColumnResonance`) on `'arch-rise'` / `'overlook'` earned blooms while active and unmuted.
   - Exposed `controller.obsidianSteppe` getter and idempotent cleanup in `stop()`.
3. **`apps/web/src/audio-director/audio-director.test.ts`**
   - Added 23rd test covering generator mode mapping (all 4 curated modes + case/whitespace + non-steppe `null`), O'Neill Option B glass-bay exclusion (defaulted `oneill-banded-v1` and banded `basalt-columns-v1`), vacuum/wrecked/submerged silence, lazy `unlock()` routing to `'ambience'`, weather wind sync, `'arch-rise'` column resonance bloom, cave damping → emergence arrival shard clink, `reducedMotion` propagation, `swapRing` reset + vacuum silence, `stop()`, and rejected-`ready` graceful fallback.

## Verification

- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-director/audio-director.test.ts src/sound-mixer/sound-mixer.test.ts src/skeleton/bundle-diet.test.ts`: **3/3 files, 38/38 PASS (`audio-director.test.ts` 23/23, `sound-mixer.test.ts` 12/12, `bundle-diet.test.ts` 3/3)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,175` modules)**

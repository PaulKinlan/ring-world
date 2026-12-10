# 2026-12-10 — Sound Mixer v6: 26-Generator Parity, Defaulted Option B (`3L+3W`), M4/M5/M6 Telemetry & A11y Hygiene

- **Author:** `[antigravity gemini-4-neon]` (`m2-audio` swarm builder)
- **Branch:** `antigravity/feat-sound-mixer-v6`
- **Issue:** `Refs #178`

## What changed

1. **Defaulted O'Neill Option B (`3L+3W`) normalization (`apps/web/src/sound-mixer/model.ts`):**
   - Updated `resolveSoundMixerBandPairs(spec)` to accept optional `generator?: string` so `ends: 'caps'` + `generator: 'oneill-banded-v1'` with omitted `bands` resolves to `3` pairs (`3L+3W`, matching live even `6` and odd `3` normalization), while explicit `bands: 1` (Option A) and open rings stay `0`.
2. **Full `26/26` live built-in generator soundscape parity (`apps/web/src/sound-mixer/model.ts`):**
   - Added curated profiles for freshly landed `#3540` generators `'bioluminescent-fjords-v1'` (`Bioluminescent Fjord Surf`) and `'redwood-calderas-v1'` (`Redwood Caldera Canopy`), plus exported `hasCuratedSoundscapeProfile(id)` verifying 100% of `listWorldGenerators()` (`26/26`) resolve to curated non-fallback profiles.
3. **Live M4/M5/M6 AudioDirector telemetry chips (`apps/web/src/sound-mixer/{model.ts,boot.ts}`):**
   - Extended `SoundMixerEngineChipId` & `extractDirectorTelemetry()` additively with `'builders-gate'` (M6 Builders' Gate), `'transit'` (M4 Maglev Transit), `'soaring'` (M6 Soaring Wind), and `'excavation'` (M5 Voxel Excavation).
   - Dormant optional M4/M5/M6 chips stay `hidden` in DOM until active (zero height increase at rest; `0 px` overlap preserved across all 8 caption/toast yield states), lighting up immediately when active.
   - Upgraded `AUDIO_DIRECTOR_STATUS_EVENT_NAME` and `A11Y_SETTINGS_*` listeners to `{ passive: true }` `WeakSet<Event>`-deduplicated `doc + win` listeners with full teardown in `stop()`.
4. **4-selector Clean View (`body.aw-clean`), isolated `NO_ACTIVE_DOC` Escape & forced-colors parity (`apps/web/src/sound-mixer/{model.ts,boot.ts}`):**
   - Added `body.aw-clean` to `isSoundMixerCleanViewActive(doc)` and `SOUND_MIXER_CSS` (4-selector Clean View hide, zero `!important`).
   - Added optional `ownRoot` isolation to `shouldCloseSoundMixerOnEscape(ev, doc, ownRoot)` so a focused background text input outside `.aw-sm-root` never traps Escape (`NO_ACTIVE_DOC` isolation).
   - Added `forced-color-adjust: auto`, `:hover:not(:disabled)`, and explicit `:disabled` (`ButtonFace` / `GrayText` / `opacity: 1`) rules inside `@media (forced-colors: active)`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/sound-mixer/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`sound-mixer.test.ts` 9/9 + `bundle-diet.test.ts` 3/3): **2/2 files, 12/12 PASS (`1.63 s`)**
- `@arcward/web` real Chromium `1440×900` (`--project chromium-isolated src/sound-mixer/sound-mixer.browser.test.ts`): **1/1 PASS (`20 ms`, `0 px` overlap across all 8 states, WCAG AA `>= 4.5:1`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,107` modules, `2.00 s`)**

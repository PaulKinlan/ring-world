# 2026-12-09 — Procedural UI cues & ring-seeded earned-moment stings (`#1263`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1263`

## What changed
- Added `packages/audio/src/stings/` implementing procedural UI cues (`ui-click`, `survey-tick`, `waypoint-lock`) and rare ring-seeded earned-moment stings (`discovery`, `dawn`, `arch-reveal`) per `docs/design/25-audio.md` and `docs/design/30-accessibility.md`:
  - `types.ts`: deterministic `ringPaletteFromSeed(seed)` deriving per-ring root frequency and contemplative modal scale (`lydian`, `dorian`, `pentatonic`, `open-fifth`), independent `uiGain` / `musicGain` sliders, mono flag, and WCAG `formatStingCaption` metadata.
  - `voice.ts`: zero-allocation 6-partial `StingVoice` modal synthesizer with raised-cosine click-free attacks, soft-limited `<= 0.5` peak ceiling, denormal floor flushing (`1e-20`), mono collapse, and offline `renderStingToBuffers(...)` helper.
  - `player.ts`: lazy zero-idle-CPU Web Audio one-shot player (`createStingPlayer`) that caches default `ui-click` `AudioBuffer`s, enforces a 6-voice concurrency cap with oldest-voice stealing, emits WCAG captions for earned stings and waypoint locks, and tears down cleanly and idempotently on `dispose()`.
  - `stings.test.ts` & `start.browser.test.ts`: Node unit + `@arcward/perfkit` `measureBudget` tests and Chromium `OfflineAudioContext` verification.

## Measurements & Verification
- `StingVoice` 128-frame stereo discovery quantum (`@arcward/perfkit` `measureBudget`): **`raw = 0.0103 ms`, `normalised = 0.0103 ms`** (`factor = 1.00`, budget `< 0.10 ms`, **9.7× under budget**)
- `@arcward/audio` `typecheck` & Biome lint (`0` issues): PASS
- `@arcward/audio` Node Vitest (`src/stings/stings.test.ts`): **1/1 file, 4/4 tests PASS**
- `@arcward/audio` Chromium isolated (`src/stings/start.browser.test.ts`): **1/1 file, 1/1 test PASS** (`55 ms`)

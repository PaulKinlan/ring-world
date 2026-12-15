# 2026-12-15 — Complete Bare `/` World Experience Discovery Loop (`#6475`, Refs `#5375, #6449, #6445`)

- **Scope:**
  - `apps/web/src/experiences/{types,field-guide-bridge,controller,whisper,boot,boot-and-bridge.test}.ts`
  - `apps/web/src/field-guide/{experience-entries,boot,experience-entries.test}.ts`
  - `apps/web/src/audio/{moments,stings-audio-shim,stings-boot,moments.test}.ts`
  - `apps/web/src/save-registry/stores.ts`
  - `docs/log/2026-12-15-feat-6475-experience-discovery-loop.md`
- **Base commit:** `1363ff1f2` (`origin/main`)
- **Zero overlap:** Left `apps/web/src/skeleton/{wire,frame-yield}.ts`, `apps/web/src/tool-dock/boot.ts`, and `packages/render/**` untouched.

## Changes

1. **Field Guide Hydration (`apps/web/src/field-guide/experience-entries.ts`, `boot.ts`):**
   - Added bounded (`<= 16 KB`), prototype-safe `hydratePersistedExperienceHighlight` (`arcward.experiences.v1`) and `hydratePersistedSpecimenHighlight` (`arcward.specimens.v1`) filtered to the active ring key, invoked on `attachFieldGuide` mount, `onRingChange`, and cross-tab `storage` events so discoveries made before lazily opening Field Guide (`#6445`) appear immediately.
2. **Subtle Earned Discovery & Harmonic Audio Feedback (`apps/web/src/audio/{moments,stings-audio-shim,stings-boot}.ts`):**
   - Added `claimWorldExperienceMoment` (per-site deduplication + `DISCOVERY_COOLDOWN_MS`) triggering the existing `'discovery'` sting on `arcward:world-experience`.
   - Added `evaluateHarmonicStingParams` + `scheduleHarmonicBreath` on `arcward:experience-harmonic`: schedules a bounded `2.2 s` soft dual-sine breath (`<= 0.024` linear gainScale, `0.03` cap, stereo pan honoring mono mode) gated by active `running` user-gesture `AudioContext`, `!document.hidden`, `!muted`, `effectsGain > 0`, and `22 s` cooldown, cleaning up immediately on mute, tab hide, ring switch, or dispose.
3. **Calm Discovery Whisper (`apps/web/src/experiences/whisper.ts`, `boot.ts`):**
   - Renders a brief `7 s` auto-fading 1-line `[role="status"]` pill (`aw-exp-whisper`) strictly hidden under `.aw-clean` / `?benchShot=1` with `"Open Field Guide"` routing via `arcward:open-tool` -> `tool-dock` lazy launcher (`#6445`), stacked cleanly above `.aw-lore-whisper:not([hidden])`.
4. **Ring-Unique Specimen Sightings (`apps/web/src/experiences/{types,field-guide-bridge,controller,boot}.ts`):**
   - Persists unique specimen sightings in `arcward.specimens.v1` (`SPECIMENS_STORAGE_KEY`, `<= 16 KB`, `64` cap) and wires deduplicated, `10 s` rate-limited `recordSpecimenSighting()` calls from newly discovered World Experiences (`flora-lineage` / `province-anomaly`) and active `arcward:fauna-guide` sightings (`fauna-morphology` from `MorphologyGenome`).

## Checks

- Stage 1 off-GPU `pnpm check --strict --browser=none` executed after final commit on `antigravity/feat-6475-experience-discovery-loop` (results posted on `PR #6477`).

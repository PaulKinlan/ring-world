# 2026-12-15 — Complete Bare `/` World Experience Discovery Loop (`#6475`, Refs `#5375, #6449, #6445`)

- **Scope:**
  - `apps/web/src/field-guide/{experience-entries,boot,experience-entries.test}.ts`
  - `apps/web/src/experiences/{boot,field-guide-bridge,whisper,boot-and-bridge.test}.ts` (keeping modules cleanly inside existing `experiences/` / `field-guide/` / `audio/stings-boot.ts` chunks without bloating bare `/` cold-boot or chunk counts)
  - `apps/web/src/audio/{moments,stings-boot,moments.test}.ts`
- **Base commit:** `bec7ee918` (`origin/main`)

## Planned Changes

1. **Hydrate `arcward.experiences.v1` in Field Guide:** Read and validate persisted discoveries for the active `ringKey` on `attachFieldGuide` mount and `onRingChange`, plus render multi-discovery lists cleanly alongside live `arcward:world-experience` / `arcward:ring-specimen` events.
2. **Subtle Earned Discovery & Harmonic Audio Feedback:** Subscribe to `arcward:world-experience` and `arcward:experience-harmonic` in `apps/web/src/audio/stings-boot.ts` with low restrained gain, rate-limiting, and mute/a11y/hidden-tab gating.
3. **Calm Discovery Whisper (Clean-View Safe):** Show a brief auto-fading 1-line `[role="status"]` whisper on `arcward:world-experience` discovery (hidden under `.aw-clean` / `?benchShot=1`, zero persistent HUD chrome) with a gentle `"Open Field Guide"` action routing through `arcward:open-tool` -> Tools lazy launcher (`#6445`).
4. **Ring-Unique Specimen Sightings:** Wire rate-limited, deduplicated `recordSpecimenSighting()` calls from active ring fauna/flora/experience encounters with zero per-frame allocations.

## Checks

- Pending implementation & Stage 1 off-GPU `pnpm check --strict --browser=none`.

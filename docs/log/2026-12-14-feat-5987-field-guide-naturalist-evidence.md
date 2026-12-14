# Log: Field guide — naturalist evidence & species dossier (#5987)

**Date:** 2026-12-14  
**Issue:** #5987 (`enhancement`, `size-M`)  
**Branch:** `antigravity/feat-5987-field-guide-naturalist-evidence`  
**Agent:** `[antigravity gemini-4-hydrogen]` (`render-terrain`)

## Simulation facts supporting #5987 (zero invented events)

1. **Identification (`packages/worldgen/src/fauna/catalog.ts`, `morphology-genome.ts`):**
   - `generateFaunaCatalog(spec).species` (`FaunaSpecies`) provides canonical `speciesKey`, dense `id`, `lineageId`, deterministic `nameSeed` (formatted via `@arcward/address` `featureName('fauna', sp.nameSeed >>> 0)` matching `apps/web/src/fauna/guide.ts`), `bodyPlan`, `surface`, `limbCount`, `bodyLengthM`, `shoulderHeightM`, `activityCycle`, `baseRgb`/`accentRgb`, `preferredMoisture`/`preferredTemp`, `seasonPeak`, `ecologySpeciesId`, and full `MorphologyGenome` (`headProfile`, `dorsalOrnament`, `surfaceMaterial`, `spineProfile`).
   - Primary proof specimen selector (`selectPrimaryNaturalistSpecies`) picks a real `bodyPlan === 'grazer'` species (which reliably emits `graze` behavior and responds to `beckon`/`soothe`/`scatter` calls).
2. **Behaviour (`packages/sim/src/fauna/types.ts`, `steering-ts.ts`):**
   - `FAUNA_GUIDE_EVENT` (`arcward:fauna-guide`) reports real `FaunaBehaviorState` (`'graze' | 'roam' | 'flee' | 'curious' | 'roost' | 'swim' | 'glide' | 'burrow' | 'patrol'`).
   - `'observed-feeding'` requires real `behavior === 'graze'` (`FAUNA_BEHAVIOR_ID.graze === 0`), NEVER inferred from camera proximity to water (`nearWater` / `roam` / `swim` do not credit feeding).
   - Nesting and physical tracks are absent from `@arcward/sim/src/fauna`, so physical tracks remain intentionally deferred rather than fabricated.
3. **Acoustic calls (`apps/web/src/fauna/calls.ts`, `apps/web/src/audio/a11y-bridge.ts`):**
   - Listens passively to `arcward:fauna-call` (`FIELD_GUIDE_FAUNA_EVENT`) and `arcward:audio-soundscape-cue` (`fauna-call-*`), providing a live visual/captioned cue inside the guide (`[data-fg-call-caption]`, `aria-live="polite"`) that works with audio muted and never auto-opens pop-up modals.
   - Deduplicates rapid identical calls across a sliding `2_000 ms` window and holds ambiguous unattributed calls with 2+ nearby species as an unresolved acoustic lead without guessing.
4. **Photo framing & occlusion (`packages/sim/src/field-notes/facts.ts` axes):**
   - `evaluateSpeciesPhotoVisibility` verifies active `ringKey`, range (`<= 240 m`), forward dot product (`behind-camera`), horizontal & vertical FOV (`off-camera`), and terrain elevation occlusion (`occluded: true` or 6-step line-of-sight `sampleGroundH` check). Rejects ambiguous overlapping multi-species frames and unrelated landscapes; caps stored photo entries at `4` per species.
5. **Seasonal presence & return windows (`arcward:ecology`, `#5990` `migrationProvider`, `#5983`):**
   - Consumes `arcward:ecology` `seasonQuarter` / `seasonPhaseDeg` and `#5990` `UpcomingEvent` (`kind: 'migration'`) return windows when present; labels deterministic `seasonPeak` fallback as estimated; reports missing seasonal data explicitly as unavailable.
   - Keyed by canonical `(ringKey, generatorId, speciesKey)` in `localStorage` (`arcward.fieldguide.species-evidence.v1`, bounded `<= 32 KiB`, `<= 16` rings, prototype-safe sanitation, blocked-storage resilient) and exposes `getFieldGuideNaturalistSummary` for `#5983`.

## Changes (`apps/web/src/field-guide/**`)

- `species-catalog.ts`: species profile catalog, canonical ring identity, return window resolver, gentle suggestions.
- `species-photo.ts`: 3D ring-coordinate framing, terrain occlusion raymarch, candidate disambiguation.
- `species-storage.ts`: bounded/prototype-safe storage, initialization, ecology updates, `#5983` read-only summary.
- `species-evidence.ts`: pure event-driven call/behaviour/photo/fauna-guide reducers.
- `species-panel.ts`: quiet optional `Species` tab panel & `createElementNS` SVG naturalist plate renderer.
- `styles.ts`: extracted base CSS from `boot.ts` to keep `boot.ts` under legacy LOC ratchet.
- `entries.ts` & `boot.ts`: added `'species'` tab (`ArrowLeft`/`ArrowRight` reachable) and passive event hooks (`arcward:fauna-guide`, `arcward:audio-soundscape-cue`, `arcward:photo-saved`, `arcward:fauna-call`, `arcward:ecology`).
- `species-evidence.test.ts` & `field-guide.browser.test.ts`: comprehensive unit & browser verification.
- `apps/web/src/save-registry/stores.ts`: registered `local('arcward.fieldguide.species-evidence.v1')` under the existing `'field-guide'` `SAVE_SPECS` entry (required by `#5995` `stores.test.ts`).

## Verification

- `pnpm --filter @arcward/web exec biome check --write src/field-guide/ src/save-registry/stores.ts`: `16` files checked, `0` errors.
- `pnpm --filter @arcward/web typecheck`: passed (`0` errors, preserving optional `FieldGuideController` extensions for existing test mocks).
- `pnpm --filter @arcward/web exec vitest run --project node src/save-registry/stores.test.ts src/field-guide/`: `4/4` test files, `24/24` tests passed (`species-evidence.test.ts` `6/6`, `stores.test.ts` `4/4`, `field-guide.test.ts` `10/10`, `experience-entries.test.ts` `4/4`; dense 24-species/192-creature snapshot batch `< 1 ms/batch`).
- Full off-GPU `pnpm check --strict --browser=none` run recorded on PR `#issuecomment` for the latest commit; Stage-2 Chromium browser verification queued on `[chromium-slot]`.

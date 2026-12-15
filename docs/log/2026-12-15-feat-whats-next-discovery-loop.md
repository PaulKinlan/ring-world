# 2026-12-15 — Continuous Bare-`/` Discovery Loop & Reachable World Experiences (`#6607`)

**Issue:** `#6607` (Refs `#5375`)
**Role:** `[antigravity worldgen-terrain]`
**Branch:** `antigravity/feat-whats-next-discovery-loop`

## Summary

Implements Proposal #2 from the Bare-`/` "What's Next" audit so arrival discovery chains cleanly from clue to clue, Signature World Experiences sit inside a reachable first-flight horizon, and specimen/landmark cues stay alive quietly without resting HUD bloat:

1. **Multi-hop Builder clue chaining (`apps/web/src/lore-decoder/{journey-bridge,clue-ui}.ts`):**
   - Removed the single-use `if (progress.journeyClue)` short-circuit once `status === 'discovered'`. Studying a distinct unvisited site (`> 45 m` from the reached destination) or clicking the new `"Next lead"` primary action (`data-action="next-lead"`) on the reached card resolves the next unvisited sister landmark via `resolveReachableJourneyClue` using `visitedTargetIds` + `visitedTargets` and updates the compass pip immediately.
   - Added a calm fallback when all reachable leads within `4.5 km` are exhausted on explicit `"Next lead"`: clears the finished clue cleanly so the compass pip falls through to nearby landmarks or regional World Experiences.
2. **Quiet early-dismiss clue seed (`apps/web/src/first-light/boot.ts` -> `apps/web/src/lore-decoder/{journey-bridge,boot}.ts`):**
   - Dispatching `FIRST_LIGHT_CLUE_SEED_EVENT` (`'first-light:clue-seed'`) on early `first-light` dismissal (while continuing NOT to emit `first-light:next` on manual dismiss) allows `lore-decoder` to quietly seed an active Builder lead for the compass pip with zero popup cards or whisper pills.
3. **Soft compass-pip fallback (`apps/web/src/lore-decoder/{compass-pip,boot}.ts` + `apps/web/src/experiences/{boot,field-guide-bridge}.ts`):**
   - Broadcasts undiscovered regional `WorldExperienceSite` targets via `arcward:experience-targets` (`arcward:experience-targets-ready` replay for lazy load-order independence).
   - `resolveCompassPipTarget` prioritizes active clues, then unstudied Hero Landmarks / Echo Stones (`<= 800 m`), and otherwise falls back softly (`kind: 'experience'`) to the nearest undiscovered `WorldExperienceSite` within `6,000 m`.
   - `attachExperiences` keeps the active deck stable within `13.5 km` of `activeDeck.anchorPos` so approaching a `2.0–4.5 km` experience never re-rolls the destination mid-flight.
4. **Reachable `2.0–4.5 km` regional World Experience placement (`packages/worldgen/src/features/experiences/deck.ts`):**
   - Switched anchor cell quantization to a uniform `2,500 m` grid (`regionCellS = C / regionCountS`) eliminating `s = 0 / C` remainder wrap jumps, and constrained the first regional site (`k === 0`) into `[2_000, 4_500] m` (preferring `<= 3_200 m`) with full fallback to `maxRadiusM` when needed.
   - Updated pinned digests in `packages/worldgen/src/features/experiences/golden.test.ts` (`amber-arch`: `96203de447a67ed6 -> 6ce12f8ed948ab8c`, `cobalt-basin`: `3f6dddfa021c8f76 -> 5a0ab5625aee03ee`, `solstice-drum-optb`: `e1bda4ee97a75927 -> 2c071aa54aeed1c0`).
5. **`.aw-clean`-safe specimen discovery whisper (`apps/web/src/experiences/boot.ts`):**
   - When `onFaunaGuideEvent` logs a new fauna morphology sighting into `arcward.specimens.v1` (once per unique `(ringKey, category, specimenId)` with `10 s` cooldown), shows a subtle 1-line `.aw-exp-whisper` (`role="status"`, auto-fades, suppressed under `.aw-clean`).

## Empirical 5-Ring World Experience Distances (`small`, `classAtmosphere`, `terrainVersion: 2`, `openStartForRing`)

| Ring | Nearest Experience Before (from spawn) | Cue Coverage Before | Nearest Experience After (from spawn) | Nearest from `deck.anchorPos` After | Cue Coverage After |
| --- | --- | --- | --- | --- | --- |
| `amber-reach` | `7,271 m` | `3/3` | `3,460 m` | `2,105 m` | `4/4` |
| `velvet-spire` | `7,080 m` | `3/3` | `1,657 m` | `2,105 m` | `3/4` |
| `cinder-basin` | `12,831 m` | `1/3` | `3,939 m` | `3,101 m` | `4/4` |
| `frost-arch` | `2,890 m` (`anchor` `8,510 m`) | `1/5` | `2,245 m` | `2,180 m` | `5/5` |
| `lapis-reef` | `9,670 m` | `2/3` | `2,440 m` | `2,375 m` | `3/3` |

- `world-experience-deck` CPU benchmark (`deck.test.ts`): `regionRoll = 0.520 ms` (norm `0.520 ms`, budget `<= 2.0 ms`), `cached = 0.49 us` (`<= 100 us`).

## Checks

- Targeted unit suites:
  - `@arcward/worldgen`: `deck.test.ts` + `golden.test.ts` (`2/2` files, `7/7` tests passed).
  - `@arcward/web`: `first-light.test.ts` (`16/16`), `lore-decoder/` (`4/4` files), `experiences/` (`2/2` files) -> `7/7` files, `55/55` tests passed.
- Stage 1 (`--browser=none`, `0` Chromium) on `bd9ee6b8c`: `pnpm check passed on bd9ee6b8c in 54 s` (`repo checks` `24/24`, `affected` `17/17`, `bundle-budget: passed`).
- Stage 2 (`pnpm check --strict` + `17/17` `@arcward/tool-bench test:browser`): executed on merged `origin/main@7827f3b7b` (`CODE_DIFF_IDENTICAL` to `bd9ee6b8c`), receipts recorded in PR `#6613`.

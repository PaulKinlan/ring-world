# 2026-12-10 — Living Explore v8: 73 Zero-HUD Spectacles, 26-Generator & Option B Parity, Clean View & Forced-Colors Hygiene

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-living-explore-v8`
**Owned files:** `apps/web/src/living-explore/{habitat.ts,compose.ts,boot.ts,living-explore.test.ts,living-explore.browser.test.ts}`, `docs/log/2026-12-10-feat-living-explore-v8.md`

## What changed

1. **73 Zero-HUD Render Spectacles & 7th Quick-Theme (`compose.ts`):**
   - Added all 6 freshly wired `#3400` + `#3562` render spectacles into `LIVING_EXPLORE_DEFAULT_SPECTACLES` (`67 -> 73`, total `LIVING_EXPLORE_FLAGS`: `85 -> 91`): `'builders-gate'`, `'rim-launch-plumes'`, `'orbital-relays'`, `'migration-flocks'`, `'rim-wall-plumes'`, and `'cloud-glories'`.
   - Added drawer switch items under their proper `spectacleGroup` (`sky-optics`, `terrain-flora`, `habitat`), updated `world-lab` summary (`24+`), and added a 7th curated quick-theme `'orbital-rim-megastructures'` (`Orbital & Rim Megastructures`).
2. **26-Generator Biome Parity & Defaulted Option B `3L+3W` (`habitat.ts`, `boot.ts`):**
   - Added pure zero-DOM `resolveLivingExploreOptionBPairs` (normalizing even `6`, odd `3`, AND omitted `bands` on `oneill-banded-v1` -> `3` pairs / `3L+3W`) and `classifyLivingExploreHabitat` covering all 26 curated generators (`24` live + `bioluminescent-fjords-v1` & `redwood-calderas-v1`) + deterministic fallback for `27+` slugs.
   - Surfaced habitat summary inside existing `.aw-explore-modes__meta` (zero new floating HUD pills) and exposed `getHabitatSummary()` on `LivingExploreController` (synced on `onRingChange`, cleaned up on `stop()`).
3. **4-Selector Clean View (`body.aw-clean`), Isolated `NO_ACTIVE_DOC` Escape & Complete Forced-Colors Parity (`boot.ts`):**
   - Exported `EXPLORE_MODES_CSS` (zero `!important`, added `body.aw-clean`, `:hover:not(:disabled)`, `:disabled` `ButtonFace`/`GrayText`/`opacity: 1`, `[aria-pressed="true"]:hover:not(:disabled)`, and `color: inherit` inner labels).
   - Exported `isLivingExploreCleanViewActive` (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`) and isolated `isEditableKeyTarget(..., NO_ACTIVE_DOC)`.

## Verification

- `pnpm exec biome check apps/web/src/living-explore/` — 5 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/living-explore/living-explore.test.ts src/skeleton/bundle-diet.test.ts` — 2/2 files, 8/8 PASS (1.69 s).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/living-explore/living-explore.browser.test.ts` — 1/1 PASS (77 ms, `1440×900`, `0 px` overlap, all 6 new spectacles ON, 7th quick-theme `orbital-rim-megastructures`, `body.aw-clean` hide).
- `pnpm --filter @arcward/web build` — PASS (`1.88 s`).

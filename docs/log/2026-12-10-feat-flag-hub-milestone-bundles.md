# 2026-12-10 — Flag Hub M3–M6 Milestone Showcase Bundles (`?flags=flag-hub`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-flag-hub-milestone-bundles`

## Changes
1. **`apps/web/src/flag-hub/presets.ts`:**
   - Added and exported `MILESTONE_SHOWCASE_BUNDLES` with 4 curated 1-click Milestone Showcase Bundles referencing exclusively verified live flags on `origin/main` (placed at indices `6..9` of `WEB_FLAG_HUB_PRESETS`, preserving `EXPERIENCE_BUNDLE_PRESETS` at `0..5` and all upstream `FLAG_HUB_PRESETS` IDs/labels with strictly unique titles & flag sets):
     - **M3 Living Ring Showcase (`m3-living-ring-showcase`):** `ecology, fauna, underground-caves, caves-lighting, starwell-beams, living-explore`
     - **M4 Shared Worlds & Transit Showcase (`m4-shared-transit-showcase`):** `shared-edits, live-presence, transit, webmcp, agent-explorer`
     - **M5 Survival & Shelter Showcase (`m5-survival-shelter-showcase`):** `survival, building, digging, gear, audio-director`
     - **M6 Beyond the Ring Showcase (`m6-beyond-ring-showcase`):** `system-space, ringworld-flight, soaring-hud, ring-minimap`
   - Updated curated catalog descriptions (`world-lab`, `photo-studio`, `mcp-connect`, `live-presence`, `expedition-journal`) to reflect latest merged M4/M5/M6 versions.
2. **`apps/web/src/flag-hub/catalog.test.ts`:**
   - Added unit test verifying all 4 `MILESTONE_SHOWCASE_BUNDLES` exist at indices `6..9`, every flag is registered in `allFlags()` & `buildWebEntries()`, titles/IDs are strictly unique, and `applyPresetToFlags` + `matchingPresetId` round-trip cleanly.
3. **`apps/web/src/flag-hub/flag-hub-v2.browser.test.ts`:**
   - Added `await page.viewport(1440, 900);`, verified all 4 M3–M6 Milestone Showcase Bundle buttons render with `0 px` overlap and apply their verified live flags on click.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/web/src/flag-hub`: PASS
- `pnpm --filter @arcward/web typecheck`: PASS
- `@arcward/web` Node Vitest (`src/flag-hub/`, `src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` Chromium browser test (`src/flag-hub/flag-hub-v2.browser.test.ts`): verified by `@verifier-3`

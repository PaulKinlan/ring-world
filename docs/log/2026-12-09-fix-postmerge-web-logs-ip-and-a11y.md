# Post-Merge IP Hygiene & Accessibility Hardening (`apps/web` & `tools/logs`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/fix-postmerge-web-logs-ip-and-a11y`
- **Base:** `origin/main` (`7e30ef12`)

## Summary

Cleaned up post-merge external IP wording and hardened forced-colors / Escape / Clean-View accessibility hygiene across four disjoint modules without touching `@light`'s active `main-red` hotfix files (`upper-sprites/pass.ts`, `ring-minimap/boot.ts`, `ringworld-flight/tools-dock.ts`, `soaring-hud/boot.ts`):

1. **`apps/web/src/living-explore/compose.ts` & `apps/web/src/living-explore/boot.ts`**
   - Replaced external franchise wording in card labels/summaries with original Arcward terminology (`Orbital Arch Earthshine`, `orbital arch`, `Open Ring`, `O’Neill Cylinder`).
   - Hardened `@media (forced-colors: active)` in `EXPLORE_MODES_CSS`: added explicit `Canvas`/`CanvasText` drawer surfaces, `ButtonFace`/`ButtonText` button surfaces, inherited child text colors, and `(0,2,0)` `:hover` / `:focus-visible` `Highlight` / `HighlightText` overrides matching base specificity.
   - Extended `shouldCloseExploreModesOnEscape` and `onKeyStop` to accept `key === 'Escape'` in addition to `code === 'Escape'`, and added a belt-and-suspenders `!isModalOrCleanViewActive(doc)` guard around post-Escape trigger focus restoration.
   - Added unit assertions in `apps/web/src/living-explore/living-explore.test.ts` covering the hardened `forced-colors` rules and `key: 'Escape'` handling.
2. **`apps/web/src/flag-hub/presets.ts`**
   - Replaced external franchise wording in preset descriptions with Arcward orbital-ring and megastructure terminology while preserving canonical URL flag IDs.
3. **`apps/web/src/ringworld-flight/compose.ts`**
   - Replaced external franchise references in file header and JSDoc comments with Arcward orbital-megastructure & high-speed aerial flight phrasing while preserving canonical exports and URL flag keys.
4. **`tools/logs/src/activity.ts` & `tools/logs/src/activity.test.ts`**
   - Updated the open-habitat display label from the external franchise term to `'Open Ring'` and removed legacy external-franchise slug aliases in `inferWorldMetadata`.

## Verification

- `pnpm exec biome check` on all 7 modified files: `Checked 7 files in 30ms. No fixes applied.`
- `pnpm --filter @arcward/web exec tsc --noEmit`: 0 errors
- `pnpm --dir tools/logs exec tsc --noEmit`: 0 errors
- `pnpm --filter @arcward/web exec vitest run --project node src/living-explore/living-explore.test.ts src/flag-hub/catalog.test.ts src/flag-hub/boot.test.ts src/ringworld-flight/ringworld-flight.test.ts`: 4 files, 23/23 PASS
- `pnpm --dir tools/logs exec vitest run src/activity.test.ts`: 1 file, 7/7 PASS
- `pnpm --filter @arcward/web build`: `✓ built in 2.58s`
- `node tools/check/src/cli.ts`: 0 errors across all touched files (the 18 reported failures on base `7e30ef12` are strictly in the 4 unrelated pre-existing `main-red` files).
- Diff `+` line IP scan: `IP_CLEAN`.

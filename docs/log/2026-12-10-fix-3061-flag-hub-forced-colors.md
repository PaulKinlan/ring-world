# 2026-12-10 — Fix `#3061` (`flag-hub` `@media (forced-colors: active)` `:hover`/`:focus-visible` specificity)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** Closes `#3061` (items #2 `oneill-cylinder`, #3 `controls-guide`, and #4 `collector/mcp/compare-brief` are already resolved on `main`; this resolves the final remaining item #1 in `apps/web/src/flag-hub/search.ts`)
- **Branch:** `antigravity/fix-3061-flag-hub-forced-colors`

## Changes
1. **`apps/web/src/flag-hub/search.ts`:**
   - Added matching `(0,3,2)` `:hover` and `:focus-visible` selectors for `dialog.aw-flaghub-dialog button.aw-flaghub-search-clear` and `dialog.aw-flaghub-dialog button.aw-flaghub-copy-url` inside `@media (forced-colors: active)` so `ButtonFace` / `ButtonText` win over base `:hover`/`:focus-visible` custom backgrounds (`#24344f`, `#0369a1`) while keeping `outline: 2px solid Highlight` and `border-color: Highlight`.
2. **`apps/web/src/flag-hub/boot.test.ts`:**
   - Added a regression test pinning matching `(0,3,2)` `:hover` and `:focus-visible` `ButtonFace`/`ButtonText` + `Highlight` rules inside `FLAG_HUB_SEARCH_CSS`'s `@media (forced-colors: active)` block.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS (0 errors in `apps/web/src/flag-hub/**`, zero-allowlist `pr-quality-guards` clean)
- `biome check apps/web/src/flag-hub`: PASS
- `pnpm --filter @arcward/web typecheck`: PASS
- `@arcward/web` Node Vitest (`src/flag-hub/boot.test.ts`, `src/flag-hub/catalog.test.ts`, `src/flag-hub/url.test.ts`): PASS

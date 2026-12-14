# Session Log — 2026-12-14: Fix `main-red` legal privacy storage table (`#6190`)

- **Issue:** `#6190` (`main-red: apps/web legal-privacy.test.ts snapshot out of sync with SAVE_SPECS at 519ffbb07`)
- **Branch:** `antigravity/fix-6190-main-red-legal-privacy`
- **Root cause:** `eb2734cac` (`Privacy and terms pages (#5915)`) and `519ffbb07` (`Show shared-world players by default and remember when they hide (#6174)`) landed in parallel, leaving the generated `SAVE_SPECS` storage table in `apps/web/public/legal/privacy/index.html` missing the new `Shared world visibility` (`local storage`) entry.

## Fix

- Regenerated the `save-specs` HTML block in `apps/web/public/legal/privacy/index.html` via `pnpm --filter @arcward/web exec vitest run --project node -u src/save-registry/legal-privacy.test.ts` (adds `<tr><td>Shared world visibility</td><td>local storage</td></tr>` under `How you like the game`).

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node -u src/save-registry/legal-privacy.test.ts`: `452/452` files, `2,696/2,696` tests passed.
- Exact-head `pnpm check --strict` receipt recorded on the pull request.
